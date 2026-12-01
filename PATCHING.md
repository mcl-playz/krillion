# Krillion AI Practice Patch Pack

This patch targets the current `main` branch of `https://github.com/mcl-playz/krillion` as inspected on 1 December 2026.

## What it adds

- Every **AI Practice** start creates a new seven-question alcohol-education practice dive.
- Gemini generates question text and a question-specific marking rubric. The existing `classifyAnswer()` flow continues to classify each player's free-text answer.
- Each generated question set is stored on its own `runs` row, so a later practice run cannot change the questions shown in an earlier run or its answer review.
- If Gemini question generation is unavailable, the game falls back to the seven-question alcohol education set in `src/alcohol-puzzle.mjs`.
- The frontend waits up to 45 seconds for a practice-start request because question generation is an additional model call.
- The missing `classifyAnswer` import in the current published `src/worker.mjs` is added.

## What stays the same

- Daily mode remains one shared daily dive per browser per day.
- Practice mode remains unlimited; there is no daily practice-run cap. Each practice run is a separate record.
- Daily scores and daily population comparisons remain separate from practice scores.
- Answer classification and scoring remain server-side.
- The Gemini API key remains a Worker secret and is never exposed to the browser.

## Apply

1. Make a backup or commit your current working tree.
2. Extract this ZIP into the repository root, preserving the `src/` and `migrations/` directories.
3. From the repository root, run:

   ```bash
   node apply-ai-practice.mjs
   ```

   The script performs guarded, exact source replacements in `src/worker.mjs`, `public/app.mjs`, and `src/html.mjs`. It stops if the expected current source blocks are missing or ambiguous.
4. Apply the migration locally:

   ```bash
   npm run db:local
   ```

5. Validate locally:

   ```bash
   npm test
   npm run build
   npm run check
   npm run dev
   ```

6. For production, apply migrations using your production config before deploying:

   ```bash
   npx wrangler d1 migrations apply openkrillion --remote --config wrangler.production.jsonc
   npm run deploy
   ```

## Configuration

The feature uses the existing `GEMINI_API_KEY` secret and `GEMINI_MODEL` variable. The default model in the generator is `gemini-3.5-flash-lite`, matching the current `src/gemini.mjs` in the repository.

Set `AI_QUESTION_GENERATION=false` as a Worker variable to disable AI question generation and use the built-in alcohol practice set instead. If the key is missing or generation fails, the generator also falls back to that built-in set.

## Notes / limitations

- “Unlimited” means no daily cap on practice dives. The normal request rate limiter and Google's Gemini API quotas still apply; no hosted API can guarantee literally unlimited requests.
- Daily mode intentionally remains one attempt per day. This preserves the daily leaderboard/statistics semantics.
- Generated practice puzzles are private to the run and are not added to the shared daily puzzle bank.
- Gemini-generated content is validated for exactly seven distinct questions and bounded text/rubric lengths. It is still AI-generated educational content; review it before using it in a formal classroom assessment.
- This is a patch pack, not a replacement repository. Run the project's test/build/check commands before deploying.
