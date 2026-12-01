import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

function replaceOnce(source, before, after, label) {
  const first = source.indexOf(before);
  if (first < 0) throw new Error(`Could not find expected source block: ${label}`);
  if (source.indexOf(before, first + before.length) >= 0) {
    throw new Error(`Source block is not unique: ${label}`);
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}

const workerPath = path.join(root, 'src/worker.mjs');
let worker = fs.readFileSync(workerPath, 'utf8');

// The current repository already imports ALCOHOL_PUZZLE and classifyAnswer.
// Add only the question generator import; never duplicate existing imports.
const generatorImport = "import { generateAlcoholPuzzle } from './question-generator.mjs';";
if (!worker.includes(generatorImport)) {
  const classifierImport = "import { classifyAnswer } from './gemini.mjs';";
  if (worker.includes(classifierImport)) {
    worker = worker.replace(classifierImport, `${classifierImport}\n${generatorImport}`);
  } else {
    const anchor = "import { ALCOHOL_PUZZLE } from './alcohol-puzzle.mjs';";
    if (!worker.includes(anchor)) {
      throw new Error('Could not locate current worker imports (expected classifyAnswer or ALCOHOL_PUZZLE import)');
    }
    worker = worker.replace(anchor, `${anchor}\n${generatorImport}`);
  }
}

worker = replaceOnce(
  worker,
  '  const puzzle = await puzzleFor(env, run.date);\n  return { ...promptDTO(puzzle), runId: run.id, mode: run.mode, round: run.next_round, roundStart: run.round_start, pausedAt: run.paused_at || null, serverNow: Date.now(), completed: !!run.completed, results, score: results.reduce((s, r) => s + r.score, 0) };',
  '  const puzzle = run.puzzle_content ? JSON.parse(run.puzzle_content) : await puzzleFor(env, run.date);\n  return { ...promptDTO(puzzle), runId: run.id, mode: run.mode, round: run.next_round, roundStart: run.round_start, pausedAt: run.paused_at || null, serverNow: Date.now(), completed: !!run.completed, results, score: results.reduce((s, r) => s + r.score, 0) };',
  'state puzzle selection'
);

worker = replaceOnce(
  worker,
  '    const puzzle = await puzzleFor(env, run.date);\n    const population = (await env.DB.prepare("SELECT r.id,SUM(a.score) AS score FROM runs r JOIN answers a ON a.run_id=r.id WHERE r.date=? AND r.mode=\'daily\' AND r.completed=1 GROUP BY r.id").bind(run.date).all()).results;\n    const own = await state(env, run);',
  '    const puzzle = run.puzzle_content ? JSON.parse(run.puzzle_content) : await puzzleFor(env, run.date);\n    const population = (await env.DB.prepare("SELECT r.id,SUM(a.score) AS score FROM runs r JOIN answers a ON a.run_id=r.id WHERE r.date=? AND r.mode=\'daily\' AND r.completed=1 GROUP BY r.id").bind(run.date).all()).results;\n    const own = await state(env, run);',
  'review puzzle selection'
);

worker = replaceOnce(
  worker,
  '    return json({ prompts: puzzle.prompts.map(p => ({ ...p, answers: p.answers.map(a => ({ ...a, score: TIERS[a.tier].score })).sort((a,b) => b.score - a.score || a.answer.localeCompare(b.answer)) })), population: others.length, betterThan: others.length >= 5 ? Math.round(others.filter(p => p.score < own.score).length / others.length * 100) : null, dist });',
  '    return json({ prompts: puzzle.prompts.map((p, i) => { const ownAnswer = own.results.find(r => r.round === i); const answers = Array.isArray(p.answers) ? p.answers : (ownAnswer?.answer ? [{ answer: ownAnswer.answer, tier: ownAnswer.tier }] : []); return { ...p, answers: answers.filter(a => TIERS[a.tier]).map(a => ({ ...a, score: TIERS[a.tier].score })).sort((a,b) => b.score - a.score || a.answer.localeCompare(b.answer)) }; }), population: others.length, betterThan: others.length >= 5 ? Math.round(others.filter(p => p.score < own.score).length / others.length * 100) : null, dist });',
  'review answer list'
);

// Replace the whole start handler using stable start/end markers so cookie formatting stays intact.
const startAt = worker.indexOf("  if (path === '/api/start') {");
const pauseAt = worker.indexOf("  if (path === '/api/pause') {", startAt);
if (startAt < 0 || pauseAt < 0) throw new Error('Could not locate /api/start handler');
const currentStart = worker.slice(startAt, pauseAt);
if (!currentStart.includes('INSERT OR IGNORE INTO runs')) throw new Error('Unexpected /api/start implementation');
const newStart = `  if (path === '/api/start') {
    const id = player || crypto.randomUUID(), mode = data.practice === true ? 'practice' : 'daily';
    let run = null;

    if (mode === 'practice') {
      // Each practice dive receives its own immutable generated question set.
      const puzzle = await generateAlcoholPuzzle(env, date);
      const rid = crypto.randomUUID();
      await env.DB.prepare('INSERT INTO runs(id,player,date,mode,round_start,created_at,puzzle_content) VALUES(?,?,?,?,?,?,?)')
        .bind(rid, id, date, mode, Date.now() + PREVIEW_MS, Date.now(), JSON.stringify(puzzle)).run();
      run = await ownRun(env, rid, id);
    } else {
      const puzzle = await puzzleFor(env, date);
      await saveSample(env, puzzle);
      run = await env.DB.prepare("SELECT * FROM runs WHERE player=? AND date=? AND mode='daily'").bind(id, date).first();
      if (!run) {
        const rid = crypto.randomUUID();
        await env.DB.prepare('INSERT OR IGNORE INTO runs(id,player,date,mode,round_start,created_at) VALUES(?,?,?,?,?,?)').bind(rid, id, date, mode, Date.now() + PREVIEW_MS, Date.now()).run();
        run = await env.DB.prepare("SELECT * FROM runs WHERE player=? AND date=? AND mode='daily'").bind(id, date).first();
      }
    }

    return json(await state(env, run), 200, { 'Set-Cookie': \`ok_player=\${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000\${url.protocol === 'https:' ? '; Secure' : ''}\` });
  }
`;
worker = worker.slice(0, startAt) + newStart + worker.slice(pauseAt);

worker = replaceOnce(
  worker,
  '    const puzzle = await puzzleFor(env, run.date);\n    const prompt = puzzle.prompts[run.next_round];',
  '    const puzzle = run.puzzle_content ? JSON.parse(run.puzzle_content) : await puzzleFor(env, run.date);\n    const prompt = puzzle.prompts[run.next_round];',
  'answer puzzle selection'
);

fs.writeFileSync(workerPath, worker);

const appPath = path.join(root, 'public/app.mjs');
let app = fs.readFileSync(appPath, 'utf8');
app = replaceOnce(
  app,
  "signal:AbortSignal.timeout(15000)",
  "signal:AbortSignal.timeout(45000)",
  'frontend API timeout'
);
fs.writeFileSync(appPath, app);

const htmlPath = path.join(root, 'src/html.mjs');
let html = fs.readFileSync(htmlPath, 'utf8');
html = replaceOnce(
  html,
  '<li>7 prompts a day. same for everyone.</li>',
  '<li>7 prompts in the daily dive. same for everyone.</li><li>AI-generated alcohol education practice dives whenever you like.</li>',
  'how-to copy'
);
html = replaceOnce(
  html,
  '<button id="practice-btn">PRACTICE ∞</button>',
  '<button id="practice-btn">AI PRACTICE ∞</button>',
  'practice button label'
);
html = replaceOnce(
  html,
  '<button data-action="practice">∞ Practice dive</button>',
  '<button data-action="practice">∞ AI practice dive</button>',
  'menu practice label'
);
fs.writeFileSync(htmlPath, html);

console.log('Applied AI-generated unlimited practice-dive patch.');
console.log('Next: apply migration 0003_ai_practice_puzzles.sql, then run npm test, npm run build, and npm run check.');
