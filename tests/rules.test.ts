import { describe, expect, it } from 'vitest';
import { runAudit } from '../src/core/audit';
import { flowIdFromRegistrationName, isUnlicensedOrAdministrative, ownerState } from '../src/core/models';
import { AuditContext, RULES } from '../src/core/rules';
import { findings, flow, reference, registration, triggerFlow, uses } from './helpers';

const only = (list: ReturnType<typeof findings>, ruleId: string) => {
    const matches = list.filter((f) => f.ruleId === ruleId);
    expect(matches).toHaveLength(1);
    return matches[0];
};
const ids = (list: ReturnType<typeof findings>): string[] => list.map((f) => f.ruleId);

describe('connection and flow rules', () => {
    it('gives a healthy flow no findings, matching references without regard to case', () => {
        expect(findings([flow({ references: [uses('NEW_Outlook')] })], [reference('new_outlook')])).toEqual([]);
    });
    it('FHRC001: missing reference, reported once per flow', () => {
        const f = only(findings([flow({ references: [uses('gone'), { ...uses('gone'), definitionKey: 'second' }] })]), 'FHRC001');
        expect(f).toMatchObject({ severity: 'Critical', status: 'Confirmed', referenceName: 'gone' });
    });
    it('FHRC002: no connection', () => {
        expect(only(findings([flow({ references: [uses('a')] })], [reference('a', { connectionId: ' ' })]), 'FHRC002').severity).toBe('High');
    });
    it('FHRC003: wrong connector', () => {
        expect(only(findings([flow({ references: [uses('a', 'shared_sql')] })], [reference('a')]), 'FHRC003').severity).toBe('High');
    });
    it('FHRC005: off is Info, suspended is Warning', () => {
        const list = findings([flow({ state: 'Off' }), flow({ state: 'Suspended' })]);
        expect(list.map((f) => [f.ruleId, f.severity])).toEqual([
            ['FHRC005', 'Warning'],
            ['FHRC005', 'Info'],
        ]);
    });
    it('FHRC006: disabled owner', () => {
        expect(only(findings([flow({ ownerIsDisabled: true })]), 'FHRC006').severity).toBe('Warning');
    });
    it('FHRC008: unused references only for the whole environment, and unverified when a definition is unreadable', () => {
        expect(only(findings([flow()], [reference('a')]), 'FHRC008').status).toBe('Confirmed');
        expect(ids(findings([flow()], [reference('a')], null, false))).toEqual([]);
        expect(only(findings([flow({ definitionError: 'bad' })], [reference('a')]), 'FHRC008').status).toBe('Unverified');
    });
    it('FHRC009: an unreadable definition is not checked, never healthy', () => {
        expect(only(findings([flow({ definitionLoaded: false })]), 'FHRC009').status).toBe('NotChecked');
    });
    it('FHRC013 and FHRC015: one finding per embedded or unknown connector', () => {
        const usage = (definitionKey: string, kind: 'EmbeddedConnection' | 'Unknown') => ({ ...uses(''), definitionKey, kind, connectionReferenceLogicalName: null });
        const list = findings([flow({ references: [usage('a', 'EmbeddedConnection'), usage('b', 'EmbeddedConnection'), usage('c', 'Unknown')] })]);
        expect(ids(list)).toEqual(['FHRC013', 'FHRC013', 'FHRC015']);
    });
    it('FHRC014: inactive reference', () => {
        expect(only(findings([flow({ references: [uses('a')] })], [reference('a', { isActive: false })]), 'FHRC014').severity).toBe('High');
    });
    it('sorts the most serious first', () => {
        expect(findings([flow({ state: 'Off', name: 'A' }), flow({ name: 'Z', references: [uses('gone')] })]).map((f) => f.severity)).toEqual(['Critical', 'Info']);
    });
    it('reports a broken rule and still runs the others', () => {
        const broken = { id: 'BROKEN', title: 'Broken', evaluate: () => { throw new Error('boom'); } };
        const list = runAudit(new AuditContext([flow({ ownerIsDisabled: true })], [], true), [broken, ...RULES]);
        expect(only(list, 'BROKEN')).toMatchObject({ status: 'NotChecked', severity: 'Unknown' });
        expect(ids(list)).toContain('FHRC006');
    });
});

describe('trigger rules', () => {
    it('accepts a healthy registration', () => {
        const f = triggerFlow();
        expect(findings([f], [], [registration(f)])).toEqual([]);
    });
    it('FHRC016: Critical without a registration, Warning when an older-format one may belong to it', () => {
        expect(only(findings([triggerFlow()], [], []), 'FHRC016')).toMatchObject({ severity: 'Critical', status: 'Confirmed' });
        expect(only(findings([triggerFlow()], [], [registration(null)]), 'FHRC016')).toMatchObject({ severity: 'Warning', status: 'Unverified' });
    });
    it('FHRC017: disabled registration owner, even when the flow owner is fine', () => {
        const f = triggerFlow();
        const list = findings([f], [], [registration(f, { ownerIsDisabled: true })]);
        expect(only(list, 'FHRC017').severity).toBe('Critical');
        expect(ids(list)).not.toContain('FHRC006');
    });
    it('FHRC018: unlicensed or administrative registration owner', () => {
        const f = triggerFlow();
        expect(only(findings([f], [], [registration(f, { ownerIsLicensed: false, ownerAccessMode: 1 })]), 'FHRC018')).toMatchObject({
            severity: 'High',
            evidence: { registrationOwner: 'Trigger Owner', ownerState: 'Not licensed, Administrative', registeredOn: '2026-01-15' },
        });
    });
    it('says nothing about off flows or when registrations could not be read', () => {
        const off = triggerFlow({ state: 'Off' });
        expect(ids(findings([off], [], [registration(off, { ownerIsDisabled: true })]))).toEqual(['FHRC005']);
        expect(findings([triggerFlow()], [], null)).toEqual([]);
    });
    it('FHRC019: duplicates', () => {
        const f = triggerFlow();
        expect(only(findings([f], [], [registration(f), registration(f)]), 'FHRC019').severity).toBe('Warning');
    });
    it('FHRC020 and FHRC021: user scope and always-false conditions', () => {
        const mine = triggerFlow({}, 1, 1);
        const never = triggerFlow({ triggerConditions: ['@false'] });
        const list = findings([mine, never], [], [registration(mine), registration(never)]);
        expect(only(list, 'FHRC020')).toMatchObject({ severity: 'Info', workflowId: mine.workflowId });
        expect(only(list, 'FHRC021')).toMatchObject({ severity: 'High', workflowId: never.workflowId });
    });
    it('FHRC022: unlicensed owner, but not service accounts', () => {
        const unlicensed = flow({ ownerIsLicensed: false });
        const list = findings([unlicensed, flow({ ownerIsLicensed: false, ownerAccessMode: 4 }), flow({ ownerIsLicensed: false, ownerIsApplicationUser: true })]);
        expect(only(list, 'FHRC022').workflowId).toBe(unlicensed.workflowId);
    });
    it('reads the flow id from a registration name and describes the owner', () => {
        const f = triggerFlow();
        expect(flowIdFromRegistrationName(`${f.workflowId.toUpperCase()}:MTA`)).toBe(f.workflowId);
        expect(flowIdFromRegistrationName('Legacy registration')).toBeNull();
        expect(flowIdFromRegistrationName(null)).toBeNull();
        expect(ownerState(registration(f, { ownerIsDisabled: null, ownerIsLicensed: null, ownerAccessMode: null }))).toBe('Unknown');
        expect(isUnlicensedOrAdministrative(registration(f, { ownerIsLicensed: false, ownerIsDisabled: true }))).toBe(false);
    });
});
