import { defineConfig, type Plugin } from 'vite';
import pkg from './package.json' with { type: 'json' };

/** ToolBox loads the page without module support, so the script is a classic one at the end of the body. */
function classicScript(): Plugin {
    return {
        name: 'classic-script',
        enforce: 'post',
        apply: 'build',
        transformIndexHtml(html) {
            const scripts: string[] = [];
            const rest = html.replace(/\s*<script[^>]*src="([^"]*)"[^>]*><\/script>/g, (_, src: string) => {
                scripts.push(`<script src="${src}"></script>`);
                return '';
            });
            return rest.replace(/\s+crossorigin/g, '').replace('</body>', () => `    ${scripts.join('\n    ')}\n</body>`);
        },
    };
}

export default defineConfig({
    root: 'src',
    base: './',
    define: { __TOOL_VERSION__: JSON.stringify(pkg.version), __TOOL_AUTHOR__: JSON.stringify(pkg.author), __TOOL_WEBSITE__: JSON.stringify(pkg.configurations.website) },
    plugins: [classicScript()],
    build: {
        outDir: '../dist',
        emptyOutDir: true,
        cssCodeSplit: false,
        rollupOptions: { output: { format: 'iife', inlineDynamicImports: true } },
    },
    server: { fs: { allow: ['..'] } },
    test: { root: '.', include: ['tests/**/*.test.ts'] },
} as Parameters<typeof defineConfig>[0]);
