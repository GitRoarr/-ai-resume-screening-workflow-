-- ============================================================
--  AI Resume Screening — PostgreSQL Database Schema
-- ============================================================

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- ── Job Postings ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS job_postings (
    id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    title       VARCHAR(255) NOT NULL,
    department  VARCHAR(100),
    description TEXT,
    requirements TEXT,
    skills_required JSONB DEFAULT '[]',
    min_experience  INTEGER DEFAULT 0,
    status      VARCHAR(20) DEFAULT 'active' CHECK (status IN ('active','closed','draft')),
    created_at  TIMESTAMPTZ DEFAULT NOW(),
    updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ── Candidates ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS candidates (
    id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    job_id            UUID REFERENCES job_postings(id) ON DELETE SET NULL,

    -- Personal Info
    full_name         VARCHAR(255) NOT NULL,
    email             VARCHAR(255) NOT NULL,
    phone             VARCHAR(50),
    location          VARCHAR(255),
    linkedin_url      VARCHAR(500),
    portfolio_url     VARCHAR(500),

    -- Resume
    resume_filename   VARCHAR(500),
    resume_path       VARCHAR(1000),
    resume_text       TEXT,
    source            VARCHAR(50) DEFAULT 'form' CHECK (source IN ('form','email','linkedin','referral')),

    -- AI-Parsed Fields
    skills            JSONB DEFAULT '[]',
    experience_years  DECIMAL(4,1),
    education         JSONB DEFAULT '[]',
    work_history      JSONB DEFAULT '[]',
    certifications    JSONB DEFAULT '[]',
    languages         JSONB DEFAULT '[]',
    ai_summary        TEXT,
    key_strengths     JSONB DEFAULT '[]',

    -- AI Ranking
    overall_score     INTEGER CHECK (overall_score BETWEEN 0 AND 100),
    skills_score      INTEGER CHECK (skills_score BETWEEN 0 AND 100),
    experience_score  INTEGER CHECK (experience_score BETWEEN 0 AND 100),
    education_score   INTEGER CHECK (education_score BETWEEN 0 AND 100),
    ranking_reason    TEXT,
    recommendation    VARCHAR(20) CHECK (recommendation IN ('strong_yes','yes','maybe','no')),

    -- Status
    status            VARCHAR(30) DEFAULT 'new'
                        CHECK (status IN ('new','reviewing','shortlisted','interview_scheduled',
                                          'interviewed','offer_sent','hired','rejected')),
    recruiter_notes   TEXT,
    email_sent        BOOLEAN DEFAULT FALSE,

    -- Timestamps
    applied_at        TIMESTAMPTZ DEFAULT NOW(),
    updated_at        TIMESTAMPTZ DEFAULT NOW()
);

-- ── Email Ingestion Log ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS email_ingestion_log (
    id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    message_id    VARCHAR(500) UNIQUE,
    sender_email  VARCHAR(255),
    subject       VARCHAR(500),
    received_at   TIMESTAMPTZ,
    processed     BOOLEAN DEFAULT FALSE,
    candidate_id  UUID REFERENCES candidates(id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ DEFAULT NOW()
);

-- ── Workflow Events ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS workflow_events (
    id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    candidate_id  UUID REFERENCES candidates(id) ON DELETE CASCADE,
    event_type    VARCHAR(100) NOT NULL,
    payload       JSONB DEFAULT '{}',
    status        VARCHAR(20) DEFAULT 'success',
    error_msg     TEXT,
    created_at    TIMESTAMPTZ DEFAULT NOW()
);

-- ── Indexes ──────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_candidates_email       ON candidates(email);
CREATE INDEX IF NOT EXISTS idx_candidates_status      ON candidates(status);
CREATE INDEX IF NOT EXISTS idx_candidates_score       ON candidates(overall_score DESC);
CREATE INDEX IF NOT EXISTS idx_candidates_job         ON candidates(job_id);
CREATE INDEX IF NOT EXISTS idx_candidates_applied_at  ON candidates(applied_at DESC);
CREATE INDEX IF NOT EXISTS idx_candidates_name_trgm   ON candidates USING GIN (full_name gin_trgm_ops);

-- ── Auto-update updated_at ────────────────────────────────────
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER candidates_updated_at
    BEFORE UPDATE ON candidates
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER job_postings_updated_at
    BEFORE UPDATE ON job_postings
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ── Seed: Default Job Posting ─────────────────────────────────
INSERT INTO job_postings (title, department, description, requirements, skills_required, min_experience)
VALUES
    ('Senior Full-Stack Engineer', 'Engineering',
     'We are looking for a passionate senior full-stack engineer to join our growing team. You will build scalable web applications that serve millions of users.',
     '5+ years of experience in full-stack development. Strong proficiency in React, Node.js, and PostgreSQL. Experience with cloud platforms (AWS/GCP). Strong problem-solving skills.',
     '["React", "Node.js", "PostgreSQL", "AWS", "TypeScript", "Docker", "REST APIs", "GraphQL"]',
     5),
    ('Data Scientist', 'Analytics',
     'Join our data science team to build ML models that power our product recommendations and fraud detection systems.',
     '3+ years of experience in data science or ML engineering. Proficiency in Python, TensorFlow/PyTorch. Experience with big data tools.',
     '["Python", "Machine Learning", "TensorFlow", "PyTorch", "SQL", "Spark", "Statistics", "Data Visualization"]',
     3),
    ('Product Manager', 'Product',
     'Lead product strategy and roadmap for our core platform. Work closely with engineering, design, and business teams.',
     '4+ years of product management experience. Strong analytical skills. Experience with agile methodologies.',
     '["Product Strategy", "Agile", "Data Analysis", "User Research", "Roadmap Planning", "Stakeholder Management"]',
     4)
ON CONFLICT DO NOTHING;
