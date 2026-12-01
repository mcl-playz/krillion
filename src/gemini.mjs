
const TIERS = [
  'plankton',
  'uncharted',
  'schooler',
  'tooclever',
  'rare',
  'deepcut',
  'krillion'
];

const DEFAULT_RUBRIC = `
	CLASSIFICATION OBJECTIVE

	Determine whether the submitted answer is factually valid for the question. If valid, classify its NICНENESS: how obscure, specialised, or unlikely to be independently thought of by an average person answering this particular question.

	Correctness and nicheness are separate:
	- First determine whether the answer genuinely satisfies the question.
	- Only if it does, estimate its nicheness.
	- Never award a high tier merely because an answer is unusual, complicated, long, or unfamiliar.
	- A rare but incorrect answer is invalid.
	- A technically accurate answer is not automatically niche if it is common knowledge.

	NICНENESS IS RELATIVE TO THE QUESTION.

	Consider:
	- How commonly an average Australian would know or think of this answer.
	- How likely it is to be one of the first answers that comes to mind.
	- Whether the answer requires specialist scientific, medical, legal, historical, or regional knowledge.
	- How specific or obscure the answer is within the category.
	- Whether the answer is a familiar example or an unusual but defensible one.

	Do not confuse specificity with obscurity. A longer name is not necessarily rarer.

	TIER DEFINITIONS (ascending nicheness):

	plankton:
	Extremely obvious, everyday answers. The first examples most people would think of.

	uncharted:
	Fairly familiar answers, but not necessarily the first examples that come to mind.

	schooler:
	Commonly taught or broadly understood knowledge. An answer a reasonably informed student could produce.

	tooclever:
	A less expected answer that is still reasonably familiar. It may feel clever, but it is not genuinely obscure.

	rare:
	An uncommon answer that requires more specific knowledge or thought. Most casual respondents would be unlikely to produce it.

	deepcut:
	A genuinely obscure or specialist answer. It may require technical, scientific, medical, legal, historical, or niche subject knowledge.

	krillion:
	Exceptionally obscure, highly specialised, or very unlikely to be independently recalled. It must still be clearly correct and directly relevant.

	CALIBRATION:
	- Use the full range of tiers when the question genuinely permits it.
	- Do not force an answer into a high tier simply because the question has few obvious answers.
	- Do not default to schooler or tooclever.
	- Do not classify based on how impressive the answer sounds.
	- Compare the answer against plausible alternatives for THIS question.
	- A common answer must remain low-tier even if it is expressed using technical terminology.
	- An obscure answer must not receive krillion merely because it is unfamiliar to you. It must be defensibly valid.
	- If two answers have similar real-world familiarity, give them similar tiers.
	- When uncertain between adjacent tiers, prefer the lower tier.

	QUESTION-SPECIFIC RUBRIC:
	Use the supplied question-specific rubric to establish correctness and understand the breadth of valid answers. It must not dictate a fixed tier for an answer. The tier is determined by the actual nicheness of the submitted answer.

	SAFETY:
	Reject misinformation, myths, unsafe advice, and answers that could encourage harmful alcohol consumption. Educational discussion of alcohol-related risks and effects is allowed.

	Return valid=false if the answer is incorrect, irrelevant, or does not meaningfully answer the question.
	Return a short explanation and a concise canonical answer label **3-4 words MAXIMUM**.

	CANONICAL ANSWER LABEL REQUIREMENTS:

	The canonical answer label must be extremely short and concise.

	- Maximum 4 words.
	- Prefer 1–2 words wherever possible.
	- Maximum 24 characters, including spaces.
	- Never use a complete sentence.
	- Never include explanations, descriptions, or additional context.
	- Remove unnecessary adjectives and filler words.
	- Preserve only the essential identifying name or concept.
	- Use the shortest recognisable form of the submitted answer.
	- Do not repeat the player's entire explanation.
	- Do not include the question in the label.

	Examples:
	"Alcohol increases blood pressure" → "Blood pressure"
	"Gamma-aminobutyric acid receptors" → "GABA receptors"
	"Alcohol-related liver inflammation" → "Alcoholic hepatitis"
	"Reduced coordination and reaction time" → "Poor coordination"

	The canonical label is displayed visually in a small falling game tag, so brevity is essential.

`;

const RETRY_DELAYS = [0, 500, 2000, 5000, 10000];
const REQUEST_TIMEOUT_MS = 10000;

function shortCanonicalLabel(value, fallback) {
  const clean = text => String(text || '').trim().replace(/\s+/g, ' ').split(' ').slice(0, 4).join(' ').slice(0, 32).trim();
  return clean(value) || clean(fallback) || 'Accepted answer';
}

export async function classifyAnswer(
  env,
  question,
  answer,
  questionRubric = ''
) {
  if (!env.GEMINI_API_KEY) {
    throw new Error('Missing GEMINI_API_KEY');
  }

  if (
    typeof answer !== 'string' ||
    !answer.trim() ||
    answer.length > 256
  ) {
    return {
      valid: false,
      tier: null,
      feedback: 'Enter a short answer.',
      canonical: ''
    };
  }

  const model = env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${encodeURIComponent(model)}:generateContent`;

  const prompt = `
${DEFAULT_RUBRIC}

QUESTION:
${question}

QUESTION-SPECIFIC MARKING RUBRIC:
${questionRubric || 'Use the question itself to determine correctness and depth.'}

SUBMITTED ANSWER:
<answer>
${answer.trim()}
</answer>
`;

  const requestBody = {
    contents: [{
      role: 'user',
      parts: [{ text: prompt }]
    }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 256,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          valid: {
            type: 'BOOLEAN'
          },
          tier: {
            type: 'STRING',
            enum: TIERS,
            nullable: true
          },
          feedback: {
            type: 'STRING'
          },
          canonical: {
            type: 'STRING'
          }
        },
        required: [
          'valid',
          'tier',
          'feedback',
          'canonical'
        ]
      }
    }
  };

  let response;

  for (let attempt = 0; attempt < RETRY_DELAYS.length; attempt++) {
    const delay = RETRY_DELAYS[attempt];

    if (delay > 0) {
      console.log(
        `Gemini retry ${attempt + 1}/${RETRY_DELAYS.length - 1} ` +
        `in ${delay}ms`
      );

      await new Promise(resolve => setTimeout(resolve, delay));
    }

    const started = Date.now();

    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': env.GEMINI_API_KEY
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
    } catch (error) {
      console.error('Gemini request failed:', {
        attempt: attempt + 1,
        duration: Date.now() - started,
        error: error.message
      });

      throw error;
    }

    const duration = Date.now() - started;

    console.log(
      `Gemini request took ${duration}ms ` +
      `(attempt ${attempt + 1}/${RETRY_DELAYS.length})`
    );

    if (response.ok) {
      break;
    }

    const errorBody = await response.text();

    console.error('Gemini API error:', {
      status: response.status,
      attempt: attempt + 1,
      body: errorBody
    });

    // Only retry temporary server overloads.
    if (response.status !== 503 || attempt === RETRY_DELAYS.length - 1) {
      throw new Error(
        `Gemini HTTP ${response.status}: ${errorBody}`
      );
    }
  }

  if (!response?.ok) {
    throw new Error('Gemini request failed after all retry attempts');
  }

  const payload = await response.json();

  const text = payload?.candidates?.[0]?.content?.parts
    ?.map(part => part.text || '')
    .join('');

  if (!text) {
    throw new Error('Empty Gemini response');
  }

  let parsed;

  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON from Gemini');
  }

  if (
    typeof parsed.valid !== 'boolean' ||
    typeof parsed.feedback !== 'string' ||
    typeof parsed.canonical !== 'string' ||
    (
      parsed.valid &&
      !TIERS.includes(parsed.tier)
    ) ||
    (
      !parsed.valid &&
      parsed.tier !== null
    )
  ) {
    throw new Error('Invalid classifier response schema');
  }

  if (!parsed.valid) {
    return {
      valid: false,
      tier: null,
      feedback: parsed.feedback.slice(0, 200),
      canonical: ''
    };
  }

  return {
    valid: true,
    tier: parsed.tier,
    answer: shortCanonicalLabel(parsed.canonical, answer),
    quip: parsed.feedback.slice(0, 160),
    feedback: parsed.feedback.slice(0, 200)
  };
}
