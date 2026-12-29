import {vi} from 'vitest';

const readText = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
    });

/** Runs `<script src="blob:...">` elements the way a browser does; jsdom only inserts them. */
export function runBlobScripts(): () => void {
    const blobs = new Map<string, Blob>();
    const {createObjectURL, revokeObjectURL} = URL;
    URL.createObjectURL = (blob) => {
        const url = `blob:test-${blobs.size}`;
        blobs.set(url, blob as Blob);
        return url;
    };
    URL.revokeObjectURL = () => undefined;
    const append = document.head.append.bind(document.head);
    const spy = vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
        const [node] = nodes;
        const blob = node instanceof HTMLScriptElement ? blobs.get(node.src) : undefined;
        if (!blob) {
            append(...nodes);
            return;
        }
        const script = node as HTMLScriptElement;
        void readText(blob).then((source) => {
            (0, eval)(source);
            script.onload?.(new Event('load'));
        });
    });
    return () => {
        spy.mockRestore();
        Object.assign(URL, {createObjectURL, revokeObjectURL});
    };
}
