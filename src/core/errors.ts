/** Translates Power Automate run errors into plain language. Unknown errors keep their original message. */
export interface ErrorExplanation {
    title: string;
    explanation: string;
    whatToDo: string;
    /** The most specific message found in the raw error, on one line. */
    detail: string;
    isConnectionProblem: boolean;
}

interface Entry {
    codes: string[];
    fragments: string[];
    title: string;
    explanation: string;
    whatToDo: string;
    connection?: boolean;
}

/** Order matters: the first match wins. */
const CATALOG: Entry[] = [
    {
        codes: ['InvalidConnection', 'ConnectionNotConfigured', 'ConnectionAuthorizationFailed'],
        fragments: ['invalidconnection', 'connection is not valid', 'connectionauthorizationfailed', 'connection reference'],
        title: 'Connection problem',
        explanation: 'The connection the flow uses is broken, expired, deleted or not set.',
        whatToDo: 'Fix or re-authenticate the connection (Power Automate > Connections), or point the connection reference to a working connection.',
        connection: true,
    },
    {
        codes: ['Unauthorized'],
        fragments: [' 401', '(401)', 'unauthorized', 'token is expired', 'token has expired', 'aadsts'],
        title: 'Sign-in expired',
        explanation: "The connection's sign-in is no longer valid (password change, MFA, expired token or secret).",
        whatToDo: 'Re-authenticate the connection, or renew the app registration secret or certificate.',
        connection: true,
    },
    {
        codes: ['Forbidden'],
        fragments: [' 403', '(403)', 'forbidden', 'does not have permission', 'insufficient privileges', 'missing prv', 'privilege'],
        title: 'No permission',
        explanation: "The account behind the connection isn't allowed to do this (security role, sharing, licence or a data policy).",
        whatToDo: "Give the connection's account the needed permission or role, or use a connection with the right access.",
        connection: true,
    },
    {
        codes: ['DirectApiAuthorizationRequired'],
        fragments: ['directapiauthorizationrequired', 'premium', 'licen'],
        title: 'Licence problem',
        explanation: 'A premium connector or feature is used by an account without the required licence.',
        whatToDo: 'Assign a Power Automate Premium (or per-flow/process) licence to the flow owner or caller.',
    },
    {
        codes: ['WorkflowRunActionRepetitionQuotaExceeded'],
        fragments: ['repetition'],
        title: 'Loop limit reached',
        explanation: "An 'Apply to each' or loop processed more items than allowed.",
        whatToDo: 'Filter the data at the source ($filter, $top) or use Select/Filter array instead of looping.',
    },
    {
        codes: ['TooManyRequests', 'FlowRunQuotaExceeded'],
        fragments: [' 429', '(429)', 'too many requests', 'throttl', 'quota', 'rate limit'],
        title: 'Throttled (too many requests)',
        explanation: 'The flow or connector hit a request limit. Flows throttled for 14 days in a row are turned off by Power Automate.',
        whatToDo: 'Add a delay or retry policy, reduce loops and polling, or move the flow to a higher licence.',
    },
    {
        codes: ['ActionTimedOut', 'OperationTimedOut', 'GatewayTimeout', 'Timeout'],
        fragments: ['timed out', 'timeout', ' 504'],
        title: 'Timed out',
        explanation: 'An action or a wait (approval, webhook, delay) took too long.',
        whatToDo: "Raise the action's timeout, process less data per run, or handle the timeout branch.",
    },
    {
        codes: ['NotFound'],
        fragments: [' 404', '(404)', 'not found', 'does not exist', "doesn't exist"],
        title: 'Item not found',
        explanation: "The record, file, list or resource the flow looks for doesn't exist (deleted, renamed or wrong id).",
        whatToDo: 'Check that the item exists and replace hard-coded ids with lookups.',
    },
    {
        codes: ['BadRequest'],
        fragments: [' 400', '(400)', 'bad request', 'badrequest'],
        title: 'Invalid data sent',
        explanation: 'The flow sent data the target system rejected (missing field, wrong format, value too long).',
        whatToDo: "Open the run and compare the failing action's inputs with what the system expects.",
    },
    {
        codes: ['ExpressionEvaluationFailed', 'InvalidTemplate', 'ContentConversionFailed'],
        fragments: ['expression', 'invalidtemplate', 'unable to process template', 'conversion'],
        title: 'Expression error',
        explanation: "A formula in the flow got a value it didn't expect (often empty or the wrong type).",
        whatToDo: 'Add null checks (coalesce, empty) or type conversions to the failing expression.',
    },
    {
        codes: [],
        fragments: [' 502', ' 503', 'bad gateway', 'service unavailable', 'temporarily'],
        title: 'Service temporarily unavailable',
        explanation: "The target service or gateway didn't respond. Usually temporary.",
        whatToDo: 'Turn on the retry policy for the action; if it keeps happening check the service or on-premises gateway.',
    },
    {
        codes: ['ActionFailed', 'ActionBranchingConditionNotSatisfied'],
        fragments: ['no dependent actions succeeded', 'actionfailed'],
        title: 'A step failed',
        explanation: 'One of the steps in the flow failed; this message is only the summary. The real reason is on the failed step.',
        whatToDo: 'Open the run in Power Automate and look at the red step for the actual error.',
    },
    {
        codes: [],
        fragments: ['terminate'],
        title: 'Stopped by the flow itself',
        explanation: "The flow reached a 'Terminate' step set to Failed (a business rule decided to stop).",
        whatToDo: 'Check the condition before the Terminate step; this may be expected.',
    },
];

const FALLBACK: Entry = {
    codes: [],
    fragments: [],
    title: 'Run failed',
    explanation: "The run failed with an error that isn't in the catalog.",
    whatToDo: 'Open the run in Power Automate to see the failed step and its message.',
};

export function explainError(errorCode: string | null, errorMessage: string | null): ErrorExplanation {
    const { detail, innerCode } = unwrapError(errorMessage);
    const code = (innerCode && innerCode.toLowerCase() !== 'actionfailed' ? innerCode : (errorCode ?? '')).trim().toLowerCase();
    const text = `${code} ${errorCode ?? ''} ${detail}`.toLowerCase();
    const match = CATALOG.find((e) => e.codes.some((c) => c.toLowerCase() === code) || e.fragments.some((f) => text.includes(f))) ?? FALLBACK;
    return { title: match.title, explanation: match.explanation, whatToDo: match.whatToDo, detail, isConnectionProblem: match.connection === true };
}

/** FlowRun messages are often JSON such as {"code":"ActionFailed","message":"..."}, sometimes nested. */
export function unwrapError(raw: string | null): { detail: string; innerCode: string | null } {
    let current = raw?.trim() ?? '';
    let innerCode: string | null = null;
    for (let depth = 0; depth < 4; depth++) {
        const start = current.indexOf('{');
        if (start < 0) break;
        let json: { error?: unknown; code?: unknown; message?: unknown };
        try {
            json = JSON.parse(current.slice(start));
        } catch {
            break;
        }
        const error = (json.error !== null && typeof json.error === 'object' ? json.error : json) as { code?: unknown; message?: unknown };
        if (typeof error.code === 'string' && error.code) innerCode = error.code;
        if (typeof error.message !== 'string' || !error.message) break;
        current = error.message.trim();
    }
    const single = current.replace(/\s+/g, ' ').trim();
    return { detail: single.length <= 400 ? single : single.slice(0, 400) + '...', innerCode };
}
