// index.js
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

app.get("/", (req, res) => {
  res.send("✅ Backend is running successfully!");
});


// Use service role key on server (privileged). For read-only you could use anon but verification needs service role to verify tokens.
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY; // keep secret

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

// Middleware: verify incoming Supabase access token
async function verifyTokenMiddleware(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.replace("Bearer ", "");

  if (!token) return res.status(401).json({ error: "No token provided" });

  try {
    // getUser by access token
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) {
      return res.status(401).json({ error: "Invalid token" });
    }

    req.user = data.user; // contains id (uuid), email...
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Token verification failed" });
  }
}

/**
 * GET /api/users/profile
 * returns profile info (optional: joined portfolio)
 */
app.get("/api/users/profile", verifyTokenMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    // fetch profiles or portfolio info
    const { data, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("user_id", userId)
      .limit(1)
      .maybeSingle();

    if (error) return res.status(400).json({ error: error.message });
    res.json({ profile: data || null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
});

/**
 * GET /api/portfolio
 * fetch the latest portfolio for the authenticated user
 */
app.get("/api/portfolio", verifyTokenMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const { data: portfolio, error: pErr } = await supabase
      .from("portfolios")
      .select("*")
      .eq("user_id", userId)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (pErr) return res.status(400).json({ error: pErr.message });
    if (!portfolio) return res.json({ portfolio: null });

    // fetch related records
    const [skills, education, experience, projects] = await Promise.all([
      supabase.from("skills").select("*").eq("portfolio_id", portfolio.id),
      supabase.from("education").select("*").eq("portfolio_id", portfolio.id),
      supabase.from("experience").select("*").eq("portfolio_id", portfolio.id),
      supabase.from("projects").select("*").eq("portfolio_id", portfolio.id)
    ]);

    res.json({
      portfolio,
      skills: skills.data || [],
      education: education.data || [],
      experience: experience.data || [],
      projects: projects.data || []
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
});

/**
 * POST /api/portfolio
 * Create or update a portfolio and its child resources.
 * Expects Authorization header with supabase access token.
 * Body: { portfolio: { title, photo_url, short_bio, is_draft }, skills: [...], education: [...], experience: [...], projects: [...] }
 *
 * For simplicity this example: if body includes portfolio.id -> update, otherwise create new.
 */
app.post("/api/portfolio", verifyTokenMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const payload = req.body || {};
    const p = payload.portfolio || {};

    // upsert portfolio row (simple approach)
    let portfolioRecord;
    if (p.id) {
      const { data, error } = await supabase
        .from("portfolios")
        .update({
          title: p.title,
          photo_url: p.photo_url,
          short_bio: p.short_bio,
          is_draft: p.is_draft ?? true
        })
        .eq("id", p.id)
        .select()
        .maybeSingle();
      if (error) throw error;
      portfolioRecord = data;
    } else {
      const { data, error } = await supabase
        .from("portfolios")
        .insert({
          user_id: userId,
          title: p.title || "My Portfolio",
          photo_url: p.photo_url || null,
          short_bio: p.short_bio || null,
          is_draft: p.is_draft ?? true
        })
        .select()
        .maybeSingle();
      if (error) throw error;
      portfolioRecord = data;
    }

    // Helper to replace child collections: for simplicity, delete existing and insert new
    const pid = portfolioRecord.id;

    // Replace skills
    if (Array.isArray(payload.skills)) {
      await supabase.from("skills").delete().eq("portfolio_id", pid);
      const toInsert = payload.skills.map(s => ({
        portfolio_id: pid,
        kind: s.kind,
        skill_text: s.skill_text
      }));
      if (toInsert.length) await supabase.from("skills").insert(toInsert);
    }

    // Replace education
    if (Array.isArray(payload.education)) {
      await supabase.from("education").delete().eq("portfolio_id", pid);
      const toInsert = payload.education.map(e => ({
        portfolio_id: pid,
        institute: e.institute,
        degree: e.degree,
        year: e.year,
        grade: e.grade
      }));
      if (toInsert.length) await supabase.from("education").insert(toInsert);
    }

    // Replace experience
    if (Array.isArray(payload.experience)) {
      await supabase.from("experience").delete().eq("portfolio_id", pid);
      const toInsert = payload.experience.map(ex => ({
        portfolio_id: pid,
        company_name: ex.company_name,
        start_date: ex.start_date,
        end_date: ex.end_date,
        currently_working: !!ex.currently_working,
        responsibilities: ex.responsibilities
      }));
      if (toInsert.length) await supabase.from("experience").insert(toInsert);
    }

    // Replace projects
    if (Array.isArray(payload.projects)) {
      await supabase.from("projects").delete().eq("portfolio_id", pid);
      const toInsert = payload.projects.map(pr => ({
        portfolio_id: pid,
        title: pr.title,
        description: pr.description,
        link: pr.link
      }));
      if (toInsert.length) await supabase.from("projects").insert(toInsert);
    }

    res.json({ success: true, portfolio: portfolioRecord });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message || "Server error" });
  }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Server running on ${PORT}`));
