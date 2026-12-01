import { ALCOHOL_PUZZLE } from './alcohol-puzzle.mjs';

const QUESTION_SCHEMA = {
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

const GENERATION_PROMPT = `Create a seven-question open-ended trivia/knowledge dive about alcohol education in Australia.

Requirements:
- Return exactly seven distinct questions, in a sensible progression from accessible knowledge to specialist knowledge.
- Cover a varied mix of alcohol science, effects on the body and brain, risk factors, Australian laws, and harm minimisation.
- Questions must be answerable with a short free-text response in about 25 seconds.
- Do not use multiple choice, true/false, yes/no, or questions that require personal disclosure.
- Do not encourage alcohol consumption or provide instructions for unsafe drinking.
- Keep legal questions general to Australia; acknowledge that some rules differ by state or territory.
- Each marking rubric must explain what a factually correct answer should contain and allow equivalent wording.
- Avoid repeating the same fact in multiple questions.
- Do not include answers, answer keys, tiers, or scoring. The separate classifier will assess answers.
- Use neutral, age-appropriate educational language.

QUESTION WRITING RULES:
- Generate exactly 7 questions.
- Each question must contain 3–8 words.
- Never exceed 8 words.
- Prefer short category-style prompts.
- Prefer "Name a...", "Identify a...", or "Which..." formats.
- Avoid multi-part questions.
- Do not include explanations or examples in the question.
- Each question must have a separate, detailed marking rubric.

Return only the JSON object matching the requested schema.`;

function fallback(date, dayNumber) {
  return {
    ...ALCOHOL_PUZZLE,
    date,
    dayNumber,
    source: 'Alcohol education fallback practice set',
    sample: true,
    generated: false
  };
}

function validatePrompts(value) {
  if (!Array.isArray(value) || value.length !== 7) {
    throw new Error('Question generator must return exactly seven prompts');
  }

  const seen = new Set();
  return value.map((prompt, index) => {
    if (!prompt || typeof prompt.text !== 'string' || typeof prompt.rubric !== 'string') {
      throw new Error(`Invalid generated prompt ${index + 1}`);
    }

    const text = prompt.text.trim();
    const rubric = prompt.rubric.trim();
    const key = text.toLowerCase().replace(/[^a-z0-9]/g, '');

    if (text.length < 12 || text.length > 180 || rubric.length < 20 || rubric.length > 600) {
      throw new Error(`Generated prompt ${index + 1} is outside the allowed length`);
    }
    if (seen.has(key)) throw new Error('Question generator returned duplicate prompts');
    seen.add(key);

    return { id: `ai-${index + 1}`, text, rubric };
  });
}

export async function generateAlcoholPuzzle(env, date) {
  const dayNumber = Math.floor((Date.parse(date) - Date.parse('2026-07-16')) / 86400000) + 1;
  if (!env.GEMINI_API_KEY || env.AI_QUESTION_GENERATION === 'false') {
    return fallback(date, dayNumber);
  }

  const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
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
        const error = new Error(`Gemini question generation HTTP ${response.status}: ${detail}`);
        if (response.status === 503 && attempt < delays.length - 1) {
          lastError = error;
          console.warn(`Question generation overloaded; retrying (${attempt + 1}/2)`);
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
        source: 'Gemini-generated alcohol education practice',
        generated: true,
        sample: false,
        prompts
      };
    } catch (error) {
      lastError = error;
      if (attempt === delays.length - 1 || !String(error.message).includes('HTTP 503')) break;
    }
  }

  console.warn('AI question generation failed; using the built-in practice set:', lastError?.message);
  return fallback(date, dayNumber);
}
