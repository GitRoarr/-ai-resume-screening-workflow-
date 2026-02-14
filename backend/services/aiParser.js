/**
 * AI Resume Parser Service
 * Uses OpenAI GPT-4o to extract structured data from resume text
 */
const OpenAI = require('openai');

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const MODEL = process.env.OPENAI_MODEL || 'gpt-4o';

/**
 * Parse raw resume text into structured candidate profile
 * @param {string} resumeText - Extracted plain text from resume
 * @returns {Promise<Object>} Structured candidate data
 */
async function parseResume(resumeText) {
  const systemPrompt = `You are an expert HR analyst and resume parser. Extract structured information from resumes with high accuracy. Always respond with valid JSON only, no markdown or explanation.`;

  const userPrompt = `Parse the following resume and extract all relevant information into a structured JSON object.

RESUME TEXT:
"""
${resumeText.substring(0, 12000)}
"""

Return a JSON object with EXACTLY this structure (fill in what you find, use null for missing fields, empty arrays [] for missing lists):
{
  "full_name": "string",
  "email": "string or null",
  "phone": "string or null",
  "location": "string or null (city, country)",
  "linkedin_url": "string or null",
  "portfolio_url": "string or null",
  "experience_years": number (total years of professional experience, decimal ok),
  "skills": ["array", "of", "technical", "and", "soft", "skills"],
  "education": [
    {
      "degree": "string",
      "field": "string",
      "institution": "string",
      "year": "string or null",
      "gpa": "string or null"
    }
  ],
  "work_history": [
    {
      "company": "string",
      "title": "string",
      "start_date": "string",
      "end_date": "string or 'Present'",
      "duration_months": number,
      "description": "string (key achievements/responsibilities)"
    }
  ],
  "certifications": ["array of certification names"],
  "languages": ["array of spoken languages"],
  "summary": "string (2-3 sentence professional summary based on the resume)",
  "key_strengths": ["array of 3-5 key professional strengths"]
}`;

  const response = await openai.chat.completions.create({
    model: MODEL,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.1,
    response_format: { type: 'json_object' },
    max_tokens: 2000,
  });

  try {
    const parsed = JSON.parse(response.choices[0].message.content);
    return sanitizeParsedData(parsed);
  } catch (err) {
    console.error('Failed to parse AI response as JSON:', err.message);
    throw new Error('AI returned invalid JSON for resume parsing');
  }
}

/**
 * Sanitize and validate parsed data with sensible defaults
 */
function sanitizeParsedData(data) {
  return {
    full_name: data.full_name || 'Unknown Candidate',
    email: data.email || null,
    phone: data.phone || null,
    location: data.location || null,
    linkedin_url: data.linkedin_url || null,
    portfolio_url: data.portfolio_url || null,
    experience_years: typeof data.experience_years === 'number'
      ? Math.min(Math.max(data.experience_years, 0), 50)
      : 0,
    skills: Array.isArray(data.skills) ? data.skills.slice(0, 50) : [],
    education: Array.isArray(data.education) ? data.education : [],
    work_history: Array.isArray(data.work_history) ? data.work_history : [],
    certifications: Array.isArray(data.certifications) ? data.certifications : [],
    languages: Array.isArray(data.languages) ? data.languages : [],
    ai_summary: data.summary || '',
    key_strengths: Array.isArray(data.key_strengths) ? data.key_strengths.slice(0, 5) : [],
  };
}

module.exports = { parseResume };
