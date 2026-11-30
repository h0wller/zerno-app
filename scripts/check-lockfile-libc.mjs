import { readFileSync } from 'node:fs';

const lockfile = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const packages = lockfile.packages ?? {};

const rules = [
  {
    label: '@oxc-parser GNU bindings',
    matches: (name) => name.startsWith('node_modules/@oxc-parser/binding-linux-') && name.endsWith('-gnu'),
    libc: 'glibc'
  },
  {
    label: '@oxc-parser musl bindings',
    matches: (name) => name.startsWith('node_modules/@oxc-parser/binding-linux-') && name.endsWith('-musl'),
    libc: 'musl'
  },
  {
    label: 'jscpd GNU binaries',
    matches: (name) => name.startsWith('node_modules/jscpd-linux-') && name.endsWith('-gnu'),
    libc: 'glibc'
  },
  {
    label: 'jscpd musl binaries',
    matches: (name) => name.startsWith('node_modules/jscpd-linux-') && name.endsWith('-musl'),
    libc: 'musl'
  }
];

let validated = 0;

for (const rule of rules) {
  const entries = Object.entries(packages).filter(([name]) => rule.matches(name));

  if (entries.length === 0) {
    throw new Error('package-lock.json contains no entries for ' + rule.label);
  }

  for (const [name, metadata] of entries) {
    if (!Array.isArray(metadata.libc) || metadata.libc.length !== 1 || metadata.libc[0] !== rule.libc) {
      throw new Error(
        'Invalid libc metadata for ' + name + ': expected ["' + rule.libc + '"], received ' +
        JSON.stringify(metadata.libc ?? null)
      );
    }
    validated += 1;
  }
}

console.log('Validated libc metadata for ' + validated + ' native Linux package entries.');
