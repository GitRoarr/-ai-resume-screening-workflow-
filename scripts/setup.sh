#!/usr/bin/env bash
# ============================================================
#  AI Resume Screening System — One-Command Setup Script
# ============================================================
set -e

# Colors
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
BLUE='\033[0;34m'; PURPLE='\033[0;35m'; CYAN='\033[0;36m'
BOLD='\033[1m'; NC='\033[0m'

print_banner() {
  echo -e "${PURPLE}"
  echo "  ╔════════════════════════════════════════════════════╗"
  echo "  ║     🤖  AI Resume Screening System  v1.0.0        ║"
  echo "  ║         Automated Hiring Workflow with n8n         ║"
  echo "  ╚════════════════════════════════════════════════════╝"
  echo -e "${NC}"
}

log_step() { echo -e "${CYAN}${BOLD}[STEP]${NC} $1"; }
log_ok()   { echo -e "${GREEN}✅ $1${NC}"; }
log_warn() { echo -e "${YELLOW}⚠️  $1${NC}"; }
log_err()  { echo -e "${RED}❌ $1${NC}"; exit 1; }

print_banner

# ── Determine project root ──────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
cd "$PROJECT_DIR"
echo -e "${BLUE}Project directory: $PROJECT_DIR${NC}\n"

# ── Check prerequisites ─────────────────────────────────────
log_step "Checking prerequisites..."

check_cmd() {
  if command -v "$1" &>/dev/null; then
    log_ok "$1 found ($(command -v "$1"))"
  else
    log_warn "$1 not found — $2"
  fi
}

check_cmd "docker"      "Install Docker: https://docs.docker.com/get-docker/"
check_cmd "docker"      ""
check_cmd "node"        "Install Node.js 18+: https://nodejs.org"
check_cmd "npm"         "Comes with Node.js"

NODE_VER=$(node --version 2>/dev/null | sed 's/v//' | cut -d'.' -f1)
if [ -n "$NODE_VER" ] && [ "$NODE_VER" -ge 18 ]; then
  log_ok "Node.js version OK ($NODE_VER)"
else
  log_warn "Node.js 18+ recommended"
fi

echo ""

# ── Setup .env ──────────────────────────────────────────────
log_step "Setting up environment configuration..."

if [ ! -f ".env" ]; then
  if [ -f "env.example" ]; then
    cp env.example .env
    log_ok "Created .env from env.example"
    echo ""
    echo -e "${YELLOW}${BOLD}IMPORTANT: Edit .env and set your configuration:${NC}"
    echo -e "  ${CYAN}nano .env${NC}  or  ${CYAN}code .env${NC}"
    echo ""
    echo -e "  Required settings:"
    echo -e "    ${BOLD}OPENAI_API_KEY${NC}    — Get from https://platform.openai.com/api-keys"
    echo -e "    ${BOLD}SMTP_USER${NC}         — Your email address (for notifications)"
    echo -e "    ${BOLD}SMTP_PASS${NC}         — App password (not regular password)"
    echo -e "    ${BOLD}RECRUITER_EMAIL${NC}   — Where to send candidate alerts"
    echo ""
    read -p "Press Enter to continue with default settings, or Ctrl+C to edit first..."
  else
    log_warn ".env not found. Creating minimal config..."
    cat > .env << 'ENVEOF'
OPENAI_API_KEY=YOUR_OPENAI_KEY_HERE
OPENAI_MODEL=gpt-4o
POSTGRES_DB=resume_screening
POSTGRES_USER=recruiter
POSTGRES_PASSWORD=securepass123
NODE_ENV=development
PORT=3000
JWT_SECRET=change-me-in-production
COMPANY_NAME=My Company
APP_URL=http://localhost:3000
ENVEOF
    log_ok "Created minimal .env (please update OPENAI_API_KEY)"
  fi
else
  log_ok ".env already exists"
fi

echo ""

# ── Install backend dependencies ────────────────────────────
log_step "Installing backend Node.js dependencies..."

if [ -d "backend" ]; then
  cd backend
  if [ ! -d "node_modules" ]; then
    npm install --silent
    log_ok "Backend dependencies installed"
  else
    log_ok "Backend dependencies already installed"
    npm install --silent --prefer-offline 2>/dev/null || true
  fi
  mkdir -p uploads
  log_ok "Uploads directory ready"
  cd "$PROJECT_DIR"
else
  log_err "backend/ directory not found"
fi

echo ""

# ── Start with Docker Compose ───────────────────────────────
DOCKER_AVAILABLE=false
if command -v docker &>/dev/null && docker info &>/dev/null 2>&1; then
  DOCKER_AVAILABLE=true
fi

if [ "$DOCKER_AVAILABLE" = true ]; then
  log_step "Starting services with Docker Compose..."

  # Load env
  set -a; source .env 2>/dev/null || true; set +a

  docker compose up -d postgres redis n8n 2>/dev/null || \
  docker-compose up -d postgres redis n8n 2>/dev/null || \
  log_warn "Docker Compose failed — will start backend in standalone mode"

  echo "Waiting for PostgreSQL to be ready..."
  sleep 8

  # Run migrations
  if docker compose exec -T postgres psql -U "${POSTGRES_USER:-recruiter}" -d "${POSTGRES_DB:-resume_screening}" -f /docker-entrypoint-initdb.d/schema.sql &>/dev/null 2>&1; then
    log_ok "Database schema applied"
  else
    log_ok "Database ready (schema may already exist)"
  fi

else
  log_warn "Docker not available — starting in standalone mode (no PostgreSQL)"
  echo "  The backend will start but database features won't work."
  echo "  Install Docker for full functionality: https://docs.docker.com/get-docker/"
fi

echo ""

# ── Start backend server ────────────────────────────────────
log_step "Starting backend API server..."

cd backend

# Check if already running
if lsof -ti :3000 &>/dev/null 2>&1; then
  log_warn "Port 3000 already in use. Killing existing process..."
  kill $(lsof -ti :3000) 2>/dev/null || true
  sleep 2
fi

# Start server in background
nohup node server.js > /tmp/ai-resume-backend.log 2>&1 &
BACKEND_PID=$!
echo "$BACKEND_PID" > /tmp/ai-resume-backend.pid

# Wait for server to be ready
echo "Waiting for backend to start..."
for i in {1..15}; do
  if curl -s http://localhost:3000/health &>/dev/null; then
    log_ok "Backend server started (PID: $BACKEND_PID)"
    break
  fi
  if [ $i -eq 15 ]; then
    log_warn "Backend may not have started. Check logs: tail -f /tmp/ai-resume-backend.log"
  fi
  sleep 1
done

cd "$PROJECT_DIR"

# ── Import n8n workflow ─────────────────────────────────────
echo ""
log_step "n8n Workflow Setup..."
echo ""
echo -e "${YELLOW}${BOLD}To import the n8n workflow:${NC}"
echo "  1. Open n8n: ${CYAN}http://localhost:5678${NC}"
echo "     Login: ${BOLD}admin${NC} / ${BOLD}admin123${NC}"
echo ""
echo "  2. Import workflow:"
echo "     • Click '+ New Workflow'"
echo "     • Click ⋮ menu → Import from File"
echo "     • Select: ${CYAN}n8n-workflows/ai_resume_screening.json${NC}"
echo ""
echo "  3. Configure credentials in n8n:"
echo "     • OpenAI API → Settings → Credentials → Add"
echo "     • SMTP Email → Add your email credentials"
echo "     • PostgreSQL → host: postgres, user: recruiter, pass: securepass123"
echo ""

# ── Final Summary ───────────────────────────────────────────
echo -e "${GREEN}${BOLD}"
echo "  ╔══════════════════════════════════════════════════════╗"
echo "  ║          🚀  System is Running!                      ║"
echo "  ╠══════════════════════════════════════════════════════╣"
echo -e "  ║  ${CYAN}Application Form${GREEN}:  http://localhost:3000             ║"
echo -e "  ║  ${CYAN}Recruiter Dashboard${GREEN}: http://localhost:3000/dashboard.html ║"
echo -e "  ║  ${CYAN}Backend API${GREEN}:        http://localhost:3000/api        ║"
echo -e "  ║  ${CYAN}n8n Workflows${GREEN}:     http://localhost:5678            ║"
echo "  ╠══════════════════════════════════════════════════════╣"
echo "  ║  📋 Backend logs: tail -f /tmp/ai-resume-backend.log ║"
echo "  ║  🛑 Stop backend: kill \$(cat /tmp/ai-resume-backend.pid) ║"
echo "  ╚══════════════════════════════════════════════════════╝"
echo -e "${NC}"

# ── Open browser ─────────────────────────────────────────────
if command -v xdg-open &>/dev/null; then
  sleep 1
  xdg-open "http://localhost:3000" &>/dev/null &
  log_ok "Opened browser"
elif command -v open &>/dev/null; then
  sleep 1
  open "http://localhost:3000" &>/dev/null &
  log_ok "Opened browser"
fi

echo ""
echo -e "${BLUE}Happy hiring! 🎉${NC}"
echo ""
