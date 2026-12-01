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

const GENERATION_PROMPT = `

	Create a seven-question open-ended alcohol education knowledge dive focused on Australia.

	GAME MECHANIC:
	Players submit answers to broad questions. Every valid answer is classified into one of seven nicheness tiers:

	1. plankton
   Extremely obvious, everyday answers. The first examples most people would think of.

	2. uncharted
   Familiar answers, but not necessarily the first examples that come to mind.

	3. schooler
   Commonly taught or broadly understood knowledge. An answer a reasonably informed student could produce.

	4. tooclever
   Less expected answers that are still reasonably familiar. Clever, but not genuinely obscure.

	5. rare
   Uncommon answers requiring more specific knowledge or thought.

	6. deepcut
   Genuinely obscure or specialist answers, potentially requiring technical, scientific, medical, legal, historical, or regional knowledge.

	7. krillion
   Exceptionally obscure, highly specialised answers that very few people would independently recall.

	CORE GENERATION OBJECTIVE:

	Generate exactly seven questions that each have a broad range of independently valid answers.

	CRITICAL: EVERY QUESTION MUST SUPPORT ALL SEVEN TIERS.

	For each question, there should be plausible answers that could reasonably fall into each of the seven tiers.

	A question is unsuitable if:
	- It only has a handful of plausible answers.
	- Most answers would naturally fall into the same tier.
	- It asks for one specific fact or a single predetermined answer.
	- It cannot reasonably accommodate both everyday and specialist answers.
	- Its obscure answers would only be obscure because they are technically worded versions of common answers.

	TIER-AWARE QUESTION DESIGN:

	Before finalising each question, internally brainstorm possible answers across all seven tiers.

	For each tier, consider:
	- What would an obvious answer look like?
	- What would a familiar but less obvious answer look like?
	- What would require progressively more specialised knowledge?
	- What genuinely obscure but still factually valid answers could someone provide?

	Use this internal brainstorming to assess whether the question has enough answer diversity.

	Do not simply generate seven questions and assume they support all tiers. Revise or replace questions that lack sufficient depth.

	QUESTION RULES:
	- Questions must be short, open-ended category prompts.
	- Each question must contain 4–10 words and 20–90 characters.
	- Each question should have at least 20 plausible valid answers.
	- Questions must be answerable with a short response in approximately 25 seconds.
	- Cover a varied mix of alcohol science, effects on the body and brain, risk factors, Australian laws, and harm minimisation.
	- Do not repeat the same concept across questions.
	- Do not use multiple choice, true/false, yes/no, or personal-disclosure questions.
	- Use neutral, age-appropriate educational language.
	- Do not encourage alcohol consumption or provide instructions for unsafe drinking.

	QUESTION-SPECIFIC RUBRIC:

	For each question, produce a detailed rubric that will be supplied to a separate AI answer classifier.

	The rubric MUST:

	1. Define exactly what makes an answer factually valid.
	2. Describe the broad range of different answers that could satisfy the question.
	3. Explain what distinguishes answers at EACH of the seven nicheness tiers.
	4. Explain how familiarity and specialist knowledge should influence tier placement.
	5. Explain how to distinguish genuinely obscure answers from answers that merely sound technical.
	6. Identify relevant factuality and safety boundaries.
	7. Explicitly state that the rubric is not an exhaustive list of accepted answers.
	8. Avoid assigning fixed tiers to particular answers.

	The tier descriptions must be adapted to the specific question. Do not just copy the global tier definitions into every rubric.

	IMPORTANT DISTINCTION:
	The generator designs questions to make all seven tiers possible. It does not determine the final tier of any particular answer.

	The separate classifier will judge each submitted answer independently using the question-specific rubric and the global tier definitions.

	OUTPUT:
	Return exactly seven prompts, each containing:
	- text: the question.
	- rubric: the question-specific marking and tier-calibration rubric.

	Return only the JSON object matching the requested schema.

`;


function validatePrompts(value) {
  if (!Array.isArray(value) || value.length !== 7) {
    throw new Error('Question generator must return exactly seven prompts');
  }

  const seen = new Set();

  return value.map((prompt, index) => {
    if (
      !prompt ||
      typeof prompt.text !== 'string' ||
      typeof prompt.rubric !== 'string'
    ) {
      throw new Error(`Invalid generated prompt ${index + 1}`);
    }

    const text = prompt.text.trim();
    const rubric = prompt.rubric.trim();
    const key = text.toLowerCase().replace(/[^a-z0-9]/g, '');

    // Validate question text separately.
    if (text.length < 12 || text.length > 180) {
      throw new Error(
        `Question ${index + 1} has invalid length: ${text.length} characters. ` +
        `Expected 12–180. Generated: "${text}"`
      );
    }

    // Allow detailed, question-specific seven-tier rubrics.
    if (rubric.length < 20 || rubric.length > 1800) {
      throw new Error(
        `Rubric ${index + 1} has invalid length: ${rubric.length} characters. ` +
        `Expected 20–1800.`
      );
    }

    if (seen.has(key)) {
      throw new Error(`Question ${index + 1} is a duplicate`);
    }

    seen.add(key);

    return {
      id: `ai-${index + 1}`,
      text,
      rubric
    };
  });
}


export async function generateAlcoholPuzzle(env, date) {
  if (!env.GEMINI_API_KEY) throw new Error('Missing GEMINI_API_KEY; AI question generation is required');
  if (env.AI_QUESTION_GENERATION === 'false') {
    throw new Error('AI question generation is disabled; no fallback question bank is available');
  }

  const dayNumber = Math.floor((Date.parse(date) - Date.parse('2026-07-16')) / 86400000) + 1;
  const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    contents: [{ role: 'user', parts: [{ text: GENERATION_PROMPT }] }],
    generationConfig: {
      temperature: 0.8,
      maxOutputTokens: 4096,
      responseMimeType: 'application/json',
      responseSchema: QUESTION_SCHEMA
    }
  };

  const delays = [0, 700, 1800, 5000];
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
  throw new Error(`AI question generation failed: ${lastError?.message || 'unknown error'}`);
}
