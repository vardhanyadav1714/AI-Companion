import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

// GeoNames documents these exports as unquoted, tab-delimited UTF-8 records.
const input = resolve(process.argv[2] ?? '../.verification/geonames-import');
const admin = new Map((await readFile(resolve(input, 'admin1CodesASCII.txt'), 'utf8'))
  .split(/\r?\n/).filter(Boolean).map(line => { const f = line.split('\t'); return [f[0], f[2]]; }));
const countries = new Intl.DisplayNames(['en'], { type: 'region' });
const places = (await readFile(resolve(input, 'cities5000.txt'), 'utf8')).split(/\r?\n/)
  .filter(Boolean).map(line => {
    const f = line.split('\t');
    if (f.length !== 19 || !/^\d+$/.test(f[0]) || !/^[A-Z]{2}$/.test(f[8])) throw new Error('Invalid GeoNames record');
    const state = admin.get(`${f[8]}.${f[10]}`) ?? '';
    return { id: f[0], name: f[2] || f[1], state, countryCode: f[8], country: countries.of(f[8]),
      population: Number(f[14]), aliases: [...new Set([f[1], ...f[3].split(',')])]
        .filter(name => name !== f[2] && name.length > 2 && name.length <= 80 && /^[a-zA-Z .'-]+$/.test(name)).slice(0, 16) };
  }).sort((a, b) => b.population - a.population || a.id.localeCompare(b.id));
if (places.length < 25000 || new Set(places.map(place => place.id)).size !== places.length) throw new Error('Incomplete or duplicate city dataset');
await mkdir(new URL('../src/data/', import.meta.url), { recursive: true });
await writeFile(new URL('../src/data/places.json', import.meta.url), JSON.stringify(places));
console.log(`Imported ${places.length} cities; ${places.filter(place => place.countryCode === 'IN').length} in India`);
