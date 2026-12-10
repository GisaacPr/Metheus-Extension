// Transpiles ESM-only dependencies (e.g. @qgustavor/srt-parser) to CommonJS so jest can load them.
const ts = require('typescript');

module.exports = {
    process(sourceText, sourcePath) {
        const { outputText } = ts.transpileModule(sourceText, {
            fileName: sourcePath,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
        });
        return { code: outputText };
    },
};
