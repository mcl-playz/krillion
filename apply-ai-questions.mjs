import fs from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const read = file => fs.readFile(path.join(root, file), 'utf8');
const write = (file, content) => fs.writeFile(path.join(root, file), content);

function replaceFunction(source, signature, nextSignature, replacement, label) {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`Could not find ${label}`);
  let end = source.indexOf(nextSignature, start + signature.length);
  if (end < 0 && nextSignature === 'async function saveSample(env, puzzle) {') {
    end = source.indexOf('function promptDTO(', start + signature.length);
  }
  if (end < 0) throw new Error(`Could not find end of ${label}`);
  return source.slice(0, start) + replacement + source.slice(end);
}

async function exists(file) {
  try { await fs.access(path.join(root, file)); return true; }
  catch { return false; }
}

const workerPath = 'src/worker.mjs';
const geminiPath = 'src/gemini.mjs';
const generatorPath = 'src/question-generator.mjs';

for (const file of [workerPath, geminiPath, 'migrations']) {
  if (!(await exists(file))) throw new Error(`Run this script from the Krillion repository root; missing ${file}`);
}

let worker = await read(workerPath);
let gemini = await read(geminiPath);

// Remove the baked-in question bank import, regardless of its whitespace.
worker = worker.replace(/^import\s*\{\s*ALCOHOL_PUZZLE\s*\}\s*from\s*['"]\.\/alcohol-puzzle\.mjs['"];?\s*\n/m, '');

// The generator import is required by both daily and practice flows.
if (!/import\s*\{\s*generateAlcoholPuzzle\s*\}\s*from\s*['"]\.\/question-generator\.mjs['"]/.test(worker)) {
  const imports = [...worker.matchAll(/^import .*;?$/gm)];
  if (!imports.length) throw new Error('Could not locate worker imports');
  const last = imports.at(-1);
  const at = last.index + last[0].length;
  worker = worker.slice(0, at) + "\nimport { generateAlcoholPuzzle } from './question-generator.mjs';" + worker.slice(at);
}

// Generate/cache the daily puzzle in D1. Ignore old baked-in/reference snapshots.
if (!worker.includes('AI-GENERATED DAILY PUZZLE')) {
  worker = replaceFunction(
    worker,
    'async function puzzleFor(env, date) {',
    'async function saveSample(env, puzzle) {',
`async function puzzleFor(env, date) {
  // AI-GENERATED DAILY PUZZLE: reuse only a previously generated puzzle.
  const cached = cache.get(date);
  if (cached?.generated === true) return cached;

  const stored = await env.DB.prepare('SELECT content FROM puzzles WHERE date=?').bind(date).first();
  if (stored?.content) {
    try {
      const puzzle = JSON.parse(stored.content);
      if (puzzle.generated === true && puzzle.prompts?.length === 7) {
        cache.set(date, puzzle);
        return puzzle;
      }
    } catch {
      console.warn('Ignoring invalid cached daily puzzle:', date);
    }
  }

  const generated = await generateAlcoholPuzzle(env, date);
  if (generated.generated !== true || generated.prompts?.length !== 7) {
    throw new Error('AI question generation did not return a valid generated puzzle');
  }

  await env.DB.prepare(
    'INSERT INTO puzzles(date,day_number,source,content) VALUES(?,?,?,?) ' +
    'ON CONFLICT(date) DO UPDATE SET day_number=excluded.day_number, source=excluded.source, content=excluded.content, updated_at=CURRENT_TIMESTAMP'
  ).bind(date, generated.dayNumber, generated.source, JSON.stringify(generated)).run();

  // Read back the persisted winner so concurrent first visits converge on one puzzle.
  const saved = await env.DB.prepare('SELECT content FROM puzzles WHERE date=?').bind(date).first();
  const puzzle = saved?.content ? JSON.parse(saved.content) : generated;
  cache.set(date, puzzle);
  return puzzle;
}
`,
    'daily puzzle loader'
  );
}

// The old sample persistence path is obsolete; daily generation now persists itself.
worker = worker.replace(/^async function saveSample\(env, puzzle\) \{[\s\S]*?^\}\n/m, '');
worker = worker.replace(/^\s*await saveSample\(env, puzzle\);\s*\n/m, '\n');

// Disable legacy reference sync: it would overwrite the generated daily puzzle.
worker = worker.replace(
  /if \(path === '\/api\/admin\/sync'\) \{[\s\S]*?\n  \}/,
  "if (path === '/api/admin/sync') return fail('Reference puzzle sync is disabled; daily questions are AI-generated.', 410);"
);
worker = worker.replace(
  /async scheduled\(event,env,ctx\)\s*\{\s*ctx\.waitUntil\(syncPuzzle\(env\)\.catch\(e=>console\.error\('Scheduled reference sync failed:',e\.message\)\)\);\s*\},?/,
  "async scheduled() { /* Daily puzzles are generated on first request and persisted in D1. */ },"
);

await write(workerPath, worker);

// Replace question generator with a strict AI-only implementation (no baked-in fallback).
const generator = `const QUESTION_SCHEMA = {
  type: 'OBJECT',
  properties: {
    prompts: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          text: { type: 'STRING' },
          rubric: { type: 'STRING' }
        },
        required: ['text', 'rubric']
      }
    }
  },
  required: ['prompts']
};

const GENERATION_PROMPT = \`Create a seven-question open-ended knowledge dive about alcohol education in Australia.

Requirements:
- Return exactly seven distinct questions, progressing from accessible to specialist knowledge.
- Cover alcohol science, effects on the body and brain, risk factors, Australian laws, and harm minimisation.
- Questions must be answerable with a short free-text response in about 25 seconds.
- Each question must contain 3–8 words. Never exceed 8 words.
- Prefer concise prompts such as "Name an effect of alcohol" or "Identify a harm-minimisation strategy".
- Avoid multi-part questions, multiple choice, true/false, yes/no, and personal disclosures.
- Do not encourage alcohol consumption or unsafe drinking.
- Keep legal questions general to Australia and acknowledge state/territory differences where relevant.
- Give every question its own detailed marking rubric describing correct facts and equivalent wording.
- Avoid repeating the same fact across questions.
- Do not include answers, answer keys, tiers, or scoring.
- Use neutral, age-appropriate educational language.

Return only JSON matching the requested schema.\`;

function validatePrompts(value) {
  if (!Array.isArray(value) || value.length !== 7) {
    throw new Error('Question generator must return exactly seven prompts');
  }
  const seen = new Set();
  return value.map((prompt, index) => {
    if (!prompt || typeof prompt.text !== 'string' || typeof prompt.rubric !== 'string') {
      throw new Error(\`Invalid generated prompt \${index + 1}\`);
    }
    const text = prompt.text.trim().replace(/\\s+/g, ' ');
    const rubric = prompt.rubric.trim();
    const words = text ? text.split(' ').length : 0;
    const key = text.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (words < 3 || words > 8 || text.length > 120 || rubric.length < 20 || rubric.length > 600) {
      throw new Error(\`Generated prompt \${index + 1} is outside the allowed length\`);
    }
    if (seen.has(key)) throw new Error('Question generator returned duplicate prompts');
    seen.add(key);
    return { id: \`ai-\${index + 1}\`, text, rubric };
  });
}

export async function generateAlcoholPuzzle(env, date) {
  if (!env.GEMINI_API_KEY) throw new Error('Missing GEMINI_API_KEY; AI question generation is required');
  if (env.AI_QUESTION_GENERATION === 'false') {
    throw new Error('AI question generation is disabled; no fallback question bank is available');
  }

  const dayNumber = Math.floor((Date.parse(date) - Date.parse('2026-07-16')) / 86400000) + 1;
  const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const url = \`https://generativelanguage.googleapis.com/v1beta/models/\${encodeURIComponent(model)}:generateContent\`;
  const body = {
    contents: [{ role: 'user', parts: [{ text: GENERATION_PROMPT }] }],
    generationConfig: {
      temperature: 0.8,
      maxOutputTokens: 1800,
      responseMimeType: 'application/json',
      responseSchema: QUESTION_SCHEMA
    }
  };

  const delays = [0, 700, 1800];
  let lastError;
  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt]) await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': env.GEMINI_API_KEY
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) {
        const detail = await response.text();
        const error = new Error(\`Gemini question generation HTTP \${response.status}: \${detail}\`);
        if (response.status === 503 && attempt < delays.length - 1) {
          lastError = error;
          console.warn(\`Question generation overloaded; retrying (\${attempt + 1}/2)\`);
          continue;
        }
        throw error;
      }
      const payload = await response.json();
      const output = payload?.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('');
      if (!output) throw new Error('Gemini returned an empty question set');
      const parsed = JSON.parse(output);
      const prompts = validatePrompts(parsed.prompts);
      return {
        date,
        dayNumber,
        source: 'Gemini-generated alcohol education',
        generated: true,
        sample: false,
        prompts
      };
    } catch (error) {
      lastError = error;
      if (attempt === delays.length - 1 || !String(error.message).includes('HTTP 503')) break;
    }
  }
  throw new Error(\`AI question generation failed: \${lastError?.message || 'unknown error'}\`);
}
`;
await write(generatorPath, generator);

// Add strict short-label instructions without depending on exact rubric wording.
if (!gemini.includes('CANONICAL LABEL RULES')) {
  const marker = /Return a canonical label[^\n]*/;
  if (!marker.test(gemini)) throw new Error('Could not locate canonical-label instruction in gemini.mjs');
  gemini = gemini.replace(marker, match => `${match}\n\nCANONICAL LABEL RULES:\n- Return a concise noun phrase, not a sentence.\n- Aim for 1–3 words and never exceed 4 words.\n- Maximum 32 characters.\n- Do not explain or elaborate.\n- Preserve the most recognisable identifying part of the accepted answer.`);
}

if (!gemini.includes('function shortCanonicalLabel(')) {
  const insertAt = gemini.indexOf('export async function classifyAnswer(');
  if (insertAt < 0) throw new Error('Could not locate classifyAnswer export in gemini.mjs');
  const helper = `function shortCanonicalLabel(value, fallback) {\n  const clean = text => String(text || '').trim().replace(/\\s+/g, ' ').split(' ').slice(0, 4).join(' ').slice(0, 32).trim();\n  return clean(value) || clean(fallback) || 'Accepted answer';\n}\n\n`;
  gemini = gemini.slice(0, insertAt) + helper + gemini.slice(insertAt);
}

// Support both the old one-line canonical expression and the current
// multiline expression that already truncates words/characters.
if (!gemini.includes('answer: shortCanonicalLabel(parsed.canonical, answer)')) {
  gemini = gemini.replace(
    /answer:\s*parsed\.canonical[\s\S]*?(?=,\s*quip:)/,
    'answer: shortCanonicalLabel(parsed.canonical, answer)'
  );
}
if (!gemini.includes('answer: shortCanonicalLabel(parsed.canonical, answer)')) {
  throw new Error('Could not update canonical answer return value in gemini.mjs; inspect the answer property immediately before quip:');
}
await write(geminiPath, gemini);

// Ensure the per-run puzzle column exists, adding a migration only if absent.
const migrationDir = path.join(root, 'migrations');
const migrationFiles = (await fs.readdir(migrationDir)).filter(name => name.endsWith('.sql'));
let hasPuzzleColumn = false;
for (const name of migrationFiles) {
  const sql = await fs.readFile(path.join(migrationDir, name), 'utf8');
  if (/puzzle_content/i.test(sql)) hasPuzzleColumn = true;
}
if (!hasPuzzleColumn) {
  const numbers = migrationFiles.map(name => Number(name.match(/^(\d+)/)?.[1] || 0));
  const next = String(Math.max(0, ...numbers) + 1).padStart(4, '0');
  await fs.writeFile(path.join(migrationDir, `${next}_run_puzzle_content.sql`),
    'ALTER TABLE runs ADD COLUMN puzzle_content TEXT;\n');
  console.log(`Created migration ${next}_run_puzzle_content.sql`);
}

// Remove the hardcoded question bank now that no runtime module imports it.
const hardcodedPath = path.join(root, 'src/alcohol-puzzle.mjs');
try { await fs.unlink(hardcodedPath); console.log('Removed src/alcohol-puzzle.mjs'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }

console.log('AI-only question generation and short answer labels installed.');
console.log('Daily puzzle: generated once and persisted in D1. Practice: generated once per dive.');
console.log('If Gemini fails, the request fails; there is no hardcoded fallback.');
