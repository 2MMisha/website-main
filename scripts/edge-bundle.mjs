// Puts the edge function into one file, to paste into the Supabase dashboard:
//   node scripts/edge-bundle.mjs <out file>
import { readFileSync, writeFileSync } from 'node:fs';
import { rolldown } from 'rolldown';

const dir = new URL('../supabase/functions/app/', import.meta.url);
const { imports } = JSON.parse(readFileSync(new URL('deno.json', dir), 'utf8'));
const bundle = await rolldown({
  input: new URL('index.ts', dir).pathname,
  external: Object.values(imports),
  plugins: [{ name: 'deno-imports', resolveId: (id) => (imports[id] ? { id: imports[id], external: true } : null) }],
});
const { output } = await bundle.generate({ format: 'esm', minify: false });
if (output.length !== 1) throw new Error('expected one file');
const code = `// 2M Media: tickets as PDF, letters, staff sign-in. Built from supabase/functions/app by scripts/edge-bundle.mjs.\n${output[0].code}`;
writeFileSync(process.argv[2], code);
console.log(`${process.argv[2]}: ${Math.round(code.length / 1024)} KB`);
