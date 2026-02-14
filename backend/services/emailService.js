/**
 * Email Service
 * Sends candidate confirmations & recruiter notifications via Nodemailer
 */
const nodemailer = require('nodemailer');

let transporter = null;

function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: parseInt(process.env.SMTP_PORT || '587'),
      secure: process.env.SMTP_PORT === '465',
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
  }
  return transporter;
}

/**
 * Send application confirmation email to candidate
 */
async function sendCandidateConfirmation(candidate) {
  if (!process.env.SMTP_USER) {
    console.log('📧 Email skipped (SMTP not configured) - Candidate confirmation would be sent to:', candidate.email);
    return { skipped: true };
  }

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; margin: 0; background: #f8fafc; }
    .container { max-width: 600px; margin: 40px auto; background: white; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.08); }
    .header { background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); padding: 40px; text-align: center; }
    .header h1 { color: white; margin: 0; font-size: 28px; font-weight: 700; }
    .header p { color: rgba(255,255,255,0.85); margin: 8px 0 0; font-size: 16px; }
    .body { padding: 40px; }
    .greeting { font-size: 18px; color: #1e293b; margin-bottom: 16px; }
    .message { color: #64748b; line-height: 1.7; margin-bottom: 24px; }
    .card { background: #f8fafc; border-radius: 12px; padding: 24px; margin: 24px 0; border-left: 4px solid #6366f1; }
    .card h3 { color: #6366f1; margin: 0 0 12px; font-size: 14px; text-transform: uppercase; letter-spacing: 1px; }
    .card p { color: #334155; margin: 4px 0; font-size: 15px; }
    .steps { margin: 24px 0; }
    .step { display: flex; align-items: flex-start; margin: 16px 0; }
    .step-num { background: #6366f1; color: white; width: 28px; height: 28px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 700; flex-shrink: 0; margin-right: 16px; margin-top: 2px; }
    .step-text { color: #475569; line-height: 1.5; }
    .footer { background: #f8fafc; padding: 24px 40px; text-align: center; border-top: 1px solid #e2e8f0; }
    .footer p { color: #94a3b8; font-size: 13px; margin: 4px 0; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>✅ Application Received!</h1>
      <p>${process.env.COMPANY_NAME || 'Our Company'} Recruitment Team</p>
    </div>
    <div class="body">
      <p class="greeting">Hi ${candidate.full_name},</p>
      <p class="message">
        Thank you for applying! We've successfully received your application and our AI-powered screening system is already reviewing your profile. 
        Our recruitment team will be in touch soon.
      </p>
      <div class="card">
        <h3>📋 Application Details</h3>
        <p><strong>Position:</strong> ${candidate.position || 'Open Position'}</p>
        <p><strong>Applied On:</strong> ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>
        <p><strong>Reference ID:</strong> ${candidate.id}</p>
      </div>
      <div class="steps">
        <p style="color:#1e293b;font-weight:600;margin-bottom:8px;">What happens next?</p>
        <div class="step">
          <div class="step-num">1</div>
          <div class="step-text"><strong>AI Review</strong> — Our AI analyzes your skills and experience against the role requirements.</div>
        </div>
        <div class="step">
          <div class="step-num">2</div>
          <div class="step-text"><strong>Human Review</strong> — Our hiring team reviews top-scored candidates personally.</div>
        </div>
        <div class="step">
          <div class="step-num">3</div>
          <div class="step-text"><strong>Interview</strong> — Shortlisted candidates are invited for an interview within 5-7 business days.</div>
        </div>
      </div>
    </div>
    <div class="footer">
      <p>© ${new Date().getFullYear()} ${process.env.COMPANY_NAME || 'Company'} · Automated by AI Resume Screening System</p>
      <p>Questions? Reply to this email or visit our <a href="${process.env.APP_URL || '#'}" style="color:#6366f1;">careers page</a>.</p>
    </div>
  </div>
</body>
</html>`;

  return getTransporter().sendMail({
    from: `"${process.env.COMPANY_NAME || 'Recruitment'}" <${process.env.EMAIL_FROM || process.env.SMTP_USER}>`,
    to: candidate.email,
    subject: `✅ Application Received — ${candidate.position || 'Open Position'} at ${process.env.COMPANY_NAME || 'Our Company'}`,
    html,
  });
}

/**
 * Notify recruiter of a new high-scoring candidate
 */
async function sendRecruiterAlert(candidate, ranking) {
  if (!process.env.SMTP_USER || !process.env.RECRUITER_EMAIL) {
    console.log('📧 Recruiter alert skipped (SMTP/email not configured). Score:', ranking.overall_score);
    return { skipped: true };
  }

  const scoreColor = ranking.overall_score >= 80 ? '#22c55e' :
                     ranking.overall_score >= 60 ? '#f59e0b' : '#ef4444';
  const badge = ranking.recommendation === 'strong_yes' ? '🌟 Strong Yes' :
                ranking.recommendation === 'yes' ? '✅ Yes' :
                ranking.recommendation === 'maybe' ? '🤔 Maybe' : '❌ No';

  const html = `
<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; margin: 0; background: #f8fafc; }
    .container { max-width: 600px; margin: 40px auto; background: white; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.08); }
    .header { background: linear-gradient(135deg, #1e293b 0%, #334155 100%); padding: 32px 40px; }
    .header h1 { color: white; margin: 0 0 4px; font-size: 22px; }
    .header p { color: #94a3b8; margin: 0; }
    .body { padding: 32px 40px; }
    .score-row { display: flex; align-items: center; gap: 16px; margin: 24px 0; }
    .score-circle { width: 80px; height: 80px; border-radius: 50%; background: ${scoreColor}20; border: 3px solid ${scoreColor}; display: flex; align-items: center; justify-content: center; font-size: 24px; font-weight: 800; color: ${scoreColor}; flex-shrink: 0; }
    .score-info h2 { margin: 0 0 4px; color: #1e293b; font-size: 20px; }
    .score-info p { margin: 0; color: #64748b; }
    .badge { display: inline-block; background: ${scoreColor}20; color: ${scoreColor}; padding: 4px 12px; border-radius: 20px; font-size: 13px; font-weight: 600; margin-top: 8px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 20px 0; }
    .metric { background: #f8fafc; border-radius: 10px; padding: 16px; text-align: center; }
    .metric-val { font-size: 24px; font-weight: 700; color: #1e293b; }
    .metric-label { font-size: 12px; color: #64748b; margin-top: 4px; text-transform: uppercase; letter-spacing: 0.5px; }
    .section { margin: 20px 0; }
    .section h3 { color: #374151; font-size: 13px; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 8px; }
    .tag { display: inline-block; background: #e0e7ff; color: #4f46e5; padding: 4px 10px; border-radius: 6px; font-size: 12px; margin: 3px; }
    .reason { background: #f8fafc; border-left: 4px solid #6366f1; padding: 16px; border-radius: 0 8px 8px 0; color: #475569; line-height: 1.6; font-size: 14px; }
    .cta { text-align: center; margin: 28px 0; }
    .btn { background: linear-gradient(135deg, #6366f1, #8b5cf6); color: white; padding: 14px 32px; border-radius: 10px; text-decoration: none; font-weight: 600; font-size: 15px; display: inline-block; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>🔔 New Candidate Alert</h1>
      <p>AI Resume Screening System</p>
    </div>
    <div class="body">
      <div class="score-row">
        <div class="score-circle">${ranking.overall_score}</div>
        <div class="score-info">
          <h2>${candidate.full_name}</h2>
          <p>${candidate.position || 'Open Position'} • ${candidate.experience_years || 0} yrs experience</p>
          <span class="badge">${badge}</span>
        </div>
      </div>

      <div class="grid">
        <div class="metric">
          <div class="metric-val">${ranking.skills_score}</div>
          <div class="metric-label">Skills Match</div>
        </div>
        <div class="metric">
          <div class="metric-val">${ranking.experience_score}</div>
          <div class="metric-label">Experience</div>
        </div>
        <div class="metric">
          <div class="metric-val">${ranking.education_score}</div>
          <div class="metric-label">Education</div>
        </div>
        <div class="metric">
          <div class="metric-val">${ranking.cultural_fit_score || 'N/A'}</div>
          <div class="metric-label">Culture Fit</div>
        </div>
      </div>

      <div class="section">
        <h3>🏆 Top Skills</h3>
        ${(candidate.skills || []).slice(0, 8).map(s => `<span class="tag">${s}</span>`).join('')}
      </div>

      <div class="section">
        <h3>💡 AI Analysis</h3>
        <div class="reason">${ranking.ranking_reason}</div>
      </div>

      <div class="cta">
        <a href="${process.env.APP_URL || 'http://localhost:3000'}/dashboard.html#candidate-${candidate.id}" class="btn">
          View Full Profile →
        </a>
      </div>
    </div>
  </div>
</body>
</html>`;

  return getTransporter().sendMail({
    from: `"AI Screening Bot" <${process.env.EMAIL_FROM || process.env.SMTP_USER}>`,
    to: process.env.RECRUITER_EMAIL,
    subject: `${badge} New Candidate: ${candidate.full_name} — Score ${ranking.overall_score}/100 for ${candidate.position || 'Open Position'}`,
    html,
  });
}

module.exports = { sendCandidateConfirmation, sendRecruiterAlert };
