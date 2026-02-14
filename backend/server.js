/**
 * AI Resume Screening — Backend API Server
 * Express.js REST API with file upload, AI processing, and PostgreSQL
 */
require('dotenv').config();
const express = require('express');
const multer = require('multer');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const morgan = require('morgan');
const { v4: uuidv4 } = require('uuid');
const axios = require('axios');

const db = require('./db/database');
const { extractText } = require('./utils/pdfExtractor');
const { parseResume } = require('./services/aiParser');
const { rankCandidate, generateShortlistReport } = require('./services/aiRanker');
const { sendCandidateConfirmation, sendRecruiterAlert } = require('./services/emailService');

// ─────────────────────────────────────────────
//  App Setup
// ─────────────────────────────────────────────
const app = express();
const PORT = process.env.PORT || 3000;
const UPLOADS_DIR = path.join(__dirname, 'uploads');

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// ─────────────────────────────────────────────
//  Middleware
// ─────────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: process.env.ALLOWED_ORIGINS || '*', credentials: true }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(morgan('dev'));

// Rate limiting
app.use('/api/submit', rateLimit({
  windowMs: 15 * 60 * 1000, // 15 min
  max: 10,
  message: { error: 'Too many submissions. Please try again in 15 minutes.' },
}));

app.use('/api/', rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 120,
  message: { error: 'Rate limit exceeded.' },
}));

// ─────────────────────────────────────────────
//  Static Files (Frontend)
// ─────────────────────────────────────────────
app.use(express.static(path.join(__dirname, '..', 'frontend')));
app.use('/uploads', express.static(UPLOADS_DIR));

// ─────────────────────────────────────────────
//  File Upload Config (Multer)
// ─────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const uniqueName = `${Date.now()}-${uuidv4().slice(0, 8)}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (req, file, cb) => {
    const allowed = [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain',
    ];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only PDF, DOC, DOCX, and TXT files are allowed.'));
    }
  },
});

// ─────────────────────────────────────────────
//  ROUTES
// ─────────────────────────────────────────────

// ── Health Check ─────────────────────────────
app.get('/health', async (req, res) => {
  const dbOk = await db.ping();
  res.json({
    status: dbOk ? 'healthy' : 'degraded',
    db: dbOk ? 'connected' : 'disconnected',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
  });
});

// ── Get All Job Postings ──────────────────────
app.get('/api/jobs', async (req, res) => {
  try {
    const jobs = await db.getMany(
      `SELECT id, title, department, status, created_at,
              (SELECT COUNT(*) FROM candidates WHERE job_id = job_postings.id) as applicant_count
       FROM job_postings
       WHERE status = 'active'
       ORDER BY created_at DESC`
    );
    res.json({ success: true, data: jobs });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Submit Resume (Form) ──────────────────────
app.post('/api/submit', upload.single('resume'), async (req, res) => {
  const { name, email, phone, position, job_id, cover_letter } = req.body;
  const file = req.file;

  if (!name || !email || !file) {
    if (file) fs.unlinkSync(file.path);
    return res.status(400).json({ success: false, error: 'Name, email, and resume file are required.' });
  }

  // Email format validation
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    if (file) fs.unlinkSync(file.path);
    return res.status(400).json({ success: false, error: 'Invalid email address.' });
  }

  try {
    console.log(`📨 New submission from ${name} (${email})`);

    // 1. Extract text from resume
    console.log('📄 Extracting text from resume...');
    const resumeText = await extractText(file.path, file.mimetype);

    // 2. AI Parse resume
    console.log('🤖 AI parsing resume...');
    const parsed = await parseResume(resumeText);

    // Override email/name from form (more reliable than extracted)
    parsed.full_name = name.trim();
    parsed.email = email.trim().toLowerCase();
    if (phone) parsed.phone = phone.trim();

    // 3. Get job posting for ranking
    let jobPosting = null;
    if (job_id) {
      jobPosting = await db.getOne('SELECT * FROM job_postings WHERE id = $1', [job_id]);
    }
    if (!jobPosting && position) {
      jobPosting = await db.getOne(
        'SELECT * FROM job_postings WHERE LOWER(title) ILIKE $1 LIMIT 1',
        [`%${position}%`]
      );
    }
    if (!jobPosting) {
      jobPosting = await db.getOne('SELECT * FROM job_postings WHERE status = $1 LIMIT 1', ['active']);
    }

    // 4. AI Rank candidate
    let ranking = {
      overall_score: 50,
      skills_score: 50,
      experience_score: 50,
      education_score: 50,
      cultural_fit_score: 50,
      recommendation: 'maybe',
      ranking_reason: 'Scored against general criteria (no specific job matched).',
      strengths: parsed.key_strengths.slice(0, 3),
      gaps: [],
      interview_questions: [],
    };

    if (jobPosting) {
      console.log(`📊 Ranking against job: ${jobPosting.title}`);
      ranking = await rankCandidate(parsed, jobPosting);
    }

    // 5. Save to database
    const candidate = await db.getOne(
      `INSERT INTO candidates (
        job_id, full_name, email, phone, location,
        linkedin_url, portfolio_url,
        resume_filename, resume_path, resume_text, source,
        skills, experience_years, education, work_history,
        certifications, languages, ai_summary, key_strengths,
        overall_score, skills_score, experience_score, education_score,
        ranking_reason, recommendation, status
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
        $12,$13,$14,$15,$16,$17,$18,$19,
        $20,$21,$22,$23,$24,$25,'new'
      ) RETURNING *`,
      [
        jobPosting?.id || null,
        parsed.full_name, parsed.email, parsed.phone, parsed.location,
        parsed.linkedin_url, parsed.portfolio_url,
        file.originalname, file.path, resumeText, 'form',
        JSON.stringify(parsed.skills), parsed.experience_years,
        JSON.stringify(parsed.education), JSON.stringify(parsed.work_history),
        JSON.stringify(parsed.certifications), JSON.stringify(parsed.languages),
        parsed.ai_summary, JSON.stringify(parsed.key_strengths),
        ranking.overall_score, ranking.skills_score,
        ranking.experience_score, ranking.education_score,
        ranking.ranking_reason, ranking.recommendation,
      ]
    );

    // 6. Log workflow event
    await db.query(
      `INSERT INTO workflow_events (candidate_id, event_type, payload)
       VALUES ($1, 'submission', $2)`,
      [candidate.id, JSON.stringify({ source: 'form', job_title: jobPosting?.title })]
    );

    // 7. Trigger n8n workflow (async, non-blocking)
    triggerN8nWorkflow(candidate, ranking, jobPosting).catch(e =>
      console.warn('n8n trigger failed (non-critical):', e.message)
    );

    // 8. Send emails (async, non-blocking)
    const candidateWithPosition = { ...candidate, position: jobPosting?.title || position || 'Open Position' };
    sendCandidateConfirmation(candidateWithPosition).catch(e =>
      console.warn('Candidate email failed:', e.message)
    );

    if (ranking.overall_score >= 60) {
      sendRecruiterAlert(
        { ...candidate, position: jobPosting?.title || position || 'Open Position' },
        ranking
      ).catch(e => console.warn('Recruiter email failed:', e.message));
    }

    console.log(`✅ Candidate saved: ${candidate.full_name} | Score: ${ranking.overall_score}/100`);

    res.status(201).json({
      success: true,
      message: 'Application submitted successfully! You will receive a confirmation email.',
      data: {
        id: candidate.id,
        name: candidate.full_name,
        score: candidate.overall_score,
        recommendation: candidate.recommendation,
      },
    });
  } catch (err) {
    console.error('Submission error:', err);
    if (file && fs.existsSync(file.path)) fs.unlinkSync(file.path);
    res.status(500).json({
      success: false,
      error: 'An error occurred processing your application. Please try again.',
      details: process.env.NODE_ENV === 'development' ? err.message : undefined,
    });
  }
});

// ── Process Text Resume (n8n webhook endpoint) ─
app.post('/api/webhook/n8n-callback', async (req, res) => {
  try {
    const { candidate_id, action, data } = req.body;
    if (!candidate_id) return res.status(400).json({ error: 'candidate_id required' });

    if (action === 'update_status') {
      await db.query(
        'UPDATE candidates SET status = $1, updated_at = NOW() WHERE id = $2',
        [data.status, candidate_id]
      );
      await db.query(
        `INSERT INTO workflow_events (candidate_id, event_type, payload)
         VALUES ($1, $2, $3)`,
        [candidate_id, `n8n_${action}`, JSON.stringify(data)]
      );
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Get All Candidates ────────────────────────
app.get('/api/candidates', async (req, res) => {
  try {
    const {
      page = 1, limit = 20,
      status, job_id, min_score,
      search, recommendation,
      sort = 'overall_score', order = 'DESC',
    } = req.query;

    const offset = (parseInt(page) - 1) * parseInt(limit);
    const conditions = [];
    const params = [];

    if (status) { params.push(status); conditions.push(`c.status = $${params.length}`); }
    if (job_id) { params.push(job_id); conditions.push(`c.job_id = $${params.length}`); }
    if (min_score) { params.push(parseInt(min_score)); conditions.push(`c.overall_score >= $${params.length}`); }
    if (recommendation) { params.push(recommendation); conditions.push(`c.recommendation = $${params.length}`); }
    if (search) {
      params.push(`%${search}%`);
      const n = params.length;
      conditions.push(`(c.full_name ILIKE $${n} OR c.email ILIKE $${n})`);
    }

    const where = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
    const validSorts = ['overall_score', 'applied_at', 'experience_years', 'full_name'];
    const sortCol = validSorts.includes(sort) ? sort : 'overall_score';
    const sortDir = order.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    params.push(parseInt(limit), offset);
    const totalResult = await db.query(
      `SELECT COUNT(*) FROM candidates c ${where}`,
      params.slice(0, -2)
    );

    const candidates = await db.getMany(
      `SELECT c.id, c.full_name, c.email, c.phone, c.location,
              c.experience_years, c.skills, c.overall_score,
              c.skills_score, c.experience_score, c.education_score,
              c.recommendation, c.status, c.ai_summary, c.source,
              c.applied_at, c.resume_filename, c.key_strengths,
              j.title as job_title, j.department
       FROM candidates c
       LEFT JOIN job_postings j ON c.job_id = j.id
       ${where}
       ORDER BY c.${sortCol} ${sortDir}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    res.json({
      success: true,
      data: candidates,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: parseInt(totalResult.rows[0].count),
        pages: Math.ceil(parseInt(totalResult.rows[0].count) / parseInt(limit)),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Get Single Candidate ──────────────────────
app.get('/api/candidates/:id', async (req, res) => {
  try {
    const candidate = await db.getOne(
      `SELECT c.*, j.title as job_title, j.department, j.requirements as job_requirements
       FROM candidates c
       LEFT JOIN job_postings j ON c.job_id = j.id
       WHERE c.id = $1`,
      [req.params.id]
    );

    if (!candidate) return res.status(404).json({ success: false, error: 'Candidate not found.' });

    // Get workflow events
    const events = await db.getMany(
      `SELECT event_type, status, created_at FROM workflow_events
       WHERE candidate_id = $1 ORDER BY created_at DESC LIMIT 10`,
      [candidate.id]
    );

    res.json({ success: true, data: { ...candidate, events } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Update Candidate Status ───────────────────
app.patch('/api/candidates/:id/status', async (req, res) => {
  try {
    const { status, notes } = req.body;
    const validStatuses = ['new', 'reviewing', 'shortlisted', 'interview_scheduled',
                           'interviewed', 'offer_sent', 'hired', 'rejected'];

    if (!validStatuses.includes(status)) {
      return res.status(400).json({ success: false, error: 'Invalid status.' });
    }

    const updated = await db.getOne(
      `UPDATE candidates SET status = $1, recruiter_notes = COALESCE($2, recruiter_notes), updated_at = NOW()
       WHERE id = $3 RETURNING id, status, full_name`,
      [status, notes || null, req.params.id]
    );

    if (!updated) return res.status(404).json({ success: false, error: 'Candidate not found.' });

    await db.query(
      `INSERT INTO workflow_events (candidate_id, event_type, payload)
       VALUES ($1, 'status_update', $2)`,
      [req.params.id, JSON.stringify({ status, notes })]
    );

    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Dashboard Stats ───────────────────────────
app.get('/api/stats', async (req, res) => {
  try {
    const [totals, byStatus, byScore, recentActivity, topCandidates] = await Promise.all([
      db.getOne(`SELECT
        COUNT(*) as total,
        AVG(overall_score)::integer as avg_score,
        COUNT(*) FILTER (WHERE recommendation IN ('strong_yes','yes')) as strong_matches,
        COUNT(*) FILTER (WHERE applied_at > NOW() - INTERVAL '7 days') as this_week
        FROM candidates`),

      db.getMany(`SELECT status, COUNT(*) as count FROM candidates GROUP BY status ORDER BY count DESC`),

      db.getMany(`SELECT
        CASE
          WHEN overall_score >= 80 THEN 'Excellent (80-100)'
          WHEN overall_score >= 60 THEN 'Good (60-79)'
          WHEN overall_score >= 40 THEN 'Fair (40-59)'
          ELSE 'Low (0-39)'
        END as range,
        COUNT(*) as count
        FROM candidates
        GROUP BY range ORDER BY range DESC`),

      db.getMany(`SELECT DATE(applied_at) as date, COUNT(*) as count
        FROM candidates
        WHERE applied_at > NOW() - INTERVAL '30 days'
        GROUP BY date ORDER BY date`),

      db.getMany(`SELECT full_name, email, overall_score, recommendation, status, applied_at, job_id
        FROM candidates ORDER BY overall_score DESC LIMIT 5`),
    ]);

    res.json({
      success: true,
      data: { totals, byStatus, byScore, recentActivity, topCandidates },
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Download Resume ───────────────────────────
app.get('/api/candidates/:id/resume', async (req, res) => {
  try {
    const candidate = await db.getOne(
      'SELECT resume_path, resume_filename FROM candidates WHERE id = $1',
      [req.params.id]
    );

    if (!candidate || !candidate.resume_path) {
      return res.status(404).json({ error: 'Resume not found.' });
    }

    if (!fs.existsSync(candidate.resume_path)) {
      return res.status(404).json({ error: 'Resume file has been deleted.' });
    }

    res.download(candidate.resume_path, candidate.resume_filename);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Shortlist Report ──────────────────────────
app.get('/api/jobs/:id/shortlist', async (req, res) => {
  try {
    const job = await db.getOne('SELECT * FROM job_postings WHERE id = $1', [req.params.id]);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const topCandidates = await db.getMany(
      `SELECT * FROM candidates WHERE job_id = $1 ORDER BY overall_score DESC LIMIT 10`,
      [req.params.id]
    );

    if (topCandidates.length === 0) {
      return res.json({ success: true, data: { report: null, candidates: [] } });
    }

    const report = await generateShortlistReport(topCandidates, job);
    res.json({ success: true, data: { report, candidates: topCandidates } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── n8n Webhook: Receive Email Resume ────────
app.post('/api/email-resume', express.json(), async (req, res) => {
  try {
    const { sender, subject, resume_text, attachments } = req.body;
    if (!sender || !resume_text) {
      return res.status(400).json({ error: 'sender and resume_text required' });
    }

    // Check if already processed
    const existing = await db.getOne(
      'SELECT id FROM candidates WHERE email = $1 AND applied_at > NOW() - INTERVAL \'1 hour\'',
      [sender.toLowerCase()]
    );
    if (existing) {
      return res.json({ success: true, message: 'Duplicate submission ignored', id: existing.id });
    }

    const parsed = await parseResume(resume_text);
    parsed.email = sender.toLowerCase();

    const jobPosting = await db.getOne(
      'SELECT * FROM job_postings WHERE status = $1 LIMIT 1', ['active']
    );

    let ranking = {
      overall_score: 50, skills_score: 50, experience_score: 50,
      education_score: 50, recommendation: 'maybe',
      ranking_reason: 'Received via email.', strengths: [], gaps: [], interview_questions: [],
    };

    if (jobPosting) ranking = await rankCandidate(parsed, jobPosting);

    const candidate = await db.getOne(
      `INSERT INTO candidates (job_id, full_name, email, resume_text, source,
        skills, experience_years, education, work_history, certifications, languages,
        ai_summary, key_strengths, overall_score, skills_score, experience_score,
        education_score, ranking_reason, recommendation, status)
       VALUES ($1,$2,$3,$4,'email',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'new')
       RETURNING *`,
      [
        jobPosting?.id || null,
        parsed.full_name, parsed.email, resume_text,
        JSON.stringify(parsed.skills), parsed.experience_years,
        JSON.stringify(parsed.education), JSON.stringify(parsed.work_history),
        JSON.stringify(parsed.certifications), JSON.stringify(parsed.languages),
        parsed.ai_summary, JSON.stringify(parsed.key_strengths),
        ranking.overall_score, ranking.skills_score, ranking.experience_score,
        ranking.education_score, ranking.ranking_reason, ranking.recommendation,
      ]
    );

    res.json({ success: true, id: candidate.id, score: candidate.overall_score });
  } catch (err) {
    console.error('Email resume error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ── 404 Fallback → serve frontend ────────────
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'frontend', 'index.html'));
});

// ── Error Handler ─────────────────────────────
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ success: false, error: 'File too large. Maximum size is 10 MB.' });
    }
  }
  console.error('Unhandled error:', err);
  res.status(500).json({
    success: false,
    error: 'Internal server error.',
    details: process.env.NODE_ENV === 'development' ? err.message : undefined,
  });
});

// ─────────────────────────────────────────────
//  Helper: Trigger n8n Workflow
// ─────────────────────────────────────────────
async function triggerN8nWorkflow(candidate, ranking, jobPosting) {
  const webhookUrl = process.env.N8N_WEBHOOK_URL;
  if (!webhookUrl) return;

  await axios.post(webhookUrl, {
    event: 'new_candidate',
    candidate_id: candidate.id,
    candidate: {
      name: candidate.full_name,
      email: candidate.email,
      score: ranking.overall_score,
      recommendation: ranking.recommendation,
    },
    job: jobPosting ? { id: jobPosting.id, title: jobPosting.title } : null,
    timestamp: new Date().toISOString(),
  }, { timeout: 10000 });

  console.log('⚡ n8n workflow triggered for candidate:', candidate.full_name);
}

// ─────────────────────────────────────────────
//  Start Server
// ─────────────────────────────────────────────
async function start() {
  try {
    const dbOk = await db.ping();
    if (!dbOk) {
      console.warn('⚠️  Database not available. Some features may not work.');
    } else {
      console.log('✅ Database connected');
    }
  } catch (e) {
    console.warn('⚠️  DB check failed:', e.message);
  }

  app.listen(PORT, () => {
    console.log(`
╔══════════════════════════════════════════════════════╗
║       AI Resume Screening System — v1.0.0            ║
╠══════════════════════════════════════════════════════╣
║  🌐  App:       http://localhost:${PORT}                 ║
║  📊  Dashboard: http://localhost:${PORT}/dashboard.html  ║
║  🔌  API:       http://localhost:${PORT}/api             ║
║  ⚡  n8n:       http://localhost:5678                ║
╚══════════════════════════════════════════════════════╝
    `);
  });
}

start();
