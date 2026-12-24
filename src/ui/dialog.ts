import { h, type Child } from './dom';

/** Modal question. Resolves to false when cancelled or closed with Escape. */
export function ask(title: string, body: Child[], confirm: string, valid: () => boolean = () => true): Promise<boolean> {
    return new Promise((resolve) => {
        const ok = h('button', { type: 'button', class: 'primary', onClick: () => dialog.close('ok') }, confirm);
        const refresh = (): void => void (ok.disabled = !valid());
        const dialog = h(
            'dialog',
            { 'aria-label': title, onInput: refresh, onChange: refresh },
            h('h2', {}, title),
            ...body,
            h('div', { class: 'actions' }, h('button', { type: 'button', autofocus: true, onClick: () => dialog.close('') }, 'Cancel'), ok),
        );
        dialog.addEventListener('close', () => {
            dialog.remove();
            resolve(dialog.returnValue === 'ok');
        });
        refresh();
        document.body.append(dialog);
        dialog.showModal();
    });
}
