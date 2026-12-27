// Node module hooks: resolve `react-native` and `react` to the stubs in ./stubs, and let
// the SDK's extensionless relative imports (written for Metro) resolve the way Metro does.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export async function resolve(specifier, context, next) {
  if (specifier === 'react-native') return { url: new URL('./stubs/react-native.mjs', import.meta.url).href, shortCircuit: true };
  if (specifier === 'react') return { url: new URL('./stubs/react.mjs', import.meta.url).href, shortCircuit: true };
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.includes('/react-native-client-sdk/')
    && !/\.(m?js|json)$/.test(specifier)) {
    for (const suffix of ['.js', '/index.js']) {
      const url = new URL(specifier + suffix, context.parentURL);
      if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true, format: 'module' };
    }
  }
  return next(specifier, context);
}

// The SDK ships js-sha256 as a CommonJS/UMD file inside its ES modules (Metro accepts
// that); wrap it so Node can load it as an ES module with the same named exports.
export async function load(url, context, next) {
  if (url.includes('/react-native-client-sdk/') && url.endsWith('/fromExternal/js-sha256/index.js')) {
    const { source } = await next(url, { ...context, format: 'module' });
    const code = `const module = { exports: {} };\n${source}\nexport const sha256 = module.exports.sha256;\nexport const sha224 = module.exports.sha224;\nexport default module.exports;`;
    return { format: 'module', source: code, shortCircuit: true };
  }
  return next(url, context);
}
