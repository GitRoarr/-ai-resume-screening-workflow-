/**
 * AI Resume Ranker & Scorer Service
 * Scores candidates against job requirements using GPT-4o
 */
const OpenAI = require('openai');

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const MODEL = process.env.OPENAI_MODEL || 'gpt-4o';

/**
 * Score and rank a candidate against a job posting
 * @param {Object} candidateData - Parsed candidate profile
 * @param {Object} jobPosting    - Job requirements
 * @returns {Promise<Object>}    Scores + recommendation
 */
async function rankCandidate(candidateData, jobPosting) {
  const systemPrompt = `You are a senior technical recruiter with 15+ years of experience. Your job is to objectively evaluate candidates against job requirements and provide accurate, fair scores. Always respond with valid JSON only.`;

  const userPrompt = `Evaluate this candidate against the job requirements and provide a comprehensive score.

JOB POSTING:
Title: ${jobPosting.title}
Department: ${jobPosting.department || 'N/A'}
Requirements: ${jobPosting.requirements}
Required Skills: ${JSON.stringify(jobPosting.skills_required || [])}
Minimum Experience: ${jobPosting.min_experience || 0} years

CANDIDATE PROFILE:
Name: ${candidateData.full_name}
Experience: ${candidateData.experience_years} years
Skills: ${JSON.stringify(candidateData.skills)}
Education: ${JSON.stringify(candidateData.education)}
Work History Summary: ${candidateData.work_history.map(w =>
  `${w.title} at ${w.company} (${w.start_date} - ${w.end_date})`
).join('; ')}
Key Strengths: ${JSON.stringify(candidateData.key_strengths)}
Summary: ${candidateData.ai_summary}
Certifications: ${JSON.stringify(candidateData.certifications)}

Score this candidate on ALL criteria from 0-100 and respond with EXACTLY this JSON structure:
{
  "overall_score": number (0-100, weighted average),
  "skills_score": number (0-100, how well skills match requirements),
  "experience_score": number (0-100, quantity and relevance of experience),
  "education_score": number (0-100, education fit for role),
  "cultural_fit_score": number (0-100, soft skills and values alignment),
  "recommendation": "strong_yes" | "yes" | "maybe" | "no",
  "ranking_reason": "string (3-4 sentence detailed explanation of score and key factors)",
  "strengths": ["array of 3 top strengths relevant to this role"],
  "gaps": ["array of 2-3 gaps or areas of concern"],
  "interview_questions": ["array of 3 targeted interview questions for this candidate"]
}

Scoring guidelines:
- 90-100: Exceptional match, exceeds all requirements
- 75-89: Strong match, meets most requirements  
- 60-74: Good match, meets core requirements with some gaps
- 40-59: Partial match, significant gaps but potential
- 0-39: Poor match, does not meet minimum requirements`;

  const response = await openai.chat.completions.create({
    model: MODEL,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.2,
    response_format: { type: 'json_object' },
    max_tokens: 1200,
  });

  try {
    const ranking = JSON.parse(response.choices[0].message.content);
    return sanitizeRanking(ranking);
  } catch (err) {
    console.error('Failed to parse AI ranking response:', err.message);
    throw new Error('AI returned invalid JSON for ranking');
  }
}

/**
 * Batch rank multiple candidates for a job (sorted by score)
 * @param {Array}  candidates - Array of candidate profiles
 * @param {Object} jobPosting - Job requirements
 * @returns {Promise<Array>}  Candidates with scores, sorted descending
 */
async function rankMultipleCandidates(candidates, jobPosting) {
  const ranked = await Promise.allSettled(
    candidates.map(c => rankCandidate(c, jobPosting).then(r => ({ ...c, ...r })))
  );

  return ranked
    .filter(r => r.status === 'fulfilled')
    .map(r => r.value)
    .sort((a, b) => (b.overall_score || 0) - (a.overall_score || 0));
}

/**
 * Generate a comparative analysis report for top candidates
 */
async function generateShortlistReport(topCandidates, jobPosting) {
  const systemPrompt = `You are a senior recruiter writing an executive summary for the hiring manager. Be concise and data-driven. Respond with valid JSON only.`;

  const candidateSummaries = topCandidates.slice(0, 5).map((c, i) => ({
    rank: i + 1,
    name: c.full_name,
    score: c.overall_score,
    experience_years: c.experience_years,
    recommendation: c.recommendation,
    top_strength: c.strengths?.[0] || '',
  }));

  const userPrompt = `Create a brief hiring summary report for the ${jobPosting.title} position.

Top Candidates:
${JSON.stringify(candidateSummaries, null, 2)}

Respond with:
{
  "executive_summary": "string (2-3 sentences overview of the candidate pool quality)",
  "top_recommendation": "string (name and reason to interview first)",
  "pool_quality": "excellent" | "good" | "fair" | "poor",
  "suggested_next_steps": ["array of 3 action items for the hiring team"]
}`;

  const response = await openai.chat.completions.create({
    model: MODEL,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.3,
    response_format: { type: 'json_object' },
    max_tokens: 600,
  });

  return JSON.parse(response.choices[0].message.content);
}

function sanitizeRanking(data) {
  const clamp = (v, min = 0, max = 100) =>
    typeof v === 'number' ? Math.min(Math.max(Math.round(v), min), max) : 50;

  const validRecommendations = ['strong_yes', 'yes', 'maybe', 'no'];

  return {
    overall_score: clamp(data.overall_score),
    skills_score: clamp(data.skills_score),
    experience_score: clamp(data.experience_score),
    education_score: clamp(data.education_score),
    cultural_fit_score: clamp(data.cultural_fit_score),
    recommendation: validRecommendations.includes(data.recommendation) ? data.recommendation : 'maybe',
    ranking_reason: data.ranking_reason || 'No analysis available.',
    strengths: Array.isArray(data.strengths) ? data.strengths.slice(0, 3) : [],
    gaps: Array.isArray(data.gaps) ? data.gaps.slice(0, 3) : [],
    interview_questions: Array.isArray(data.interview_questions) ? data.interview_questions.slice(0, 3) : [],
  };
}

module.exports = { rankCandidate, rankMultipleCandidates, generateShortlistReport };
