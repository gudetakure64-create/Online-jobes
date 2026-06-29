import { useState, useEffect, useRef, useCallback, useMemo, createContext, useContext, memo } from "react";

// ─── DESIGN TOKENS ────────────────────────────────────────────────────────────
const T = {
  green:"#078930", greenDark:"#055C20", greenLight:"#E8F5ED", greenMid:"#0A9E38",
  yellow:"#FCDD09", yellowDark:"#D4B800",
  red:"#DA121A",   redLight:"#FEE8E9",
  navy:"#0A1628",  navyLight:"#112240", navyMid:"#1A3A5C", navySub:"#243B55",
  white:"#F8FAFB", gray:"#8892A4", grayLight:"#E8EDF5", offWhite:"#F4F7FB",
  purple:"#7C3AED", purpleLight:"#EDE9FE",
  orange:"#EA580C", teal:"#0D9488",
  cbe:"#003087", telebirr:"#0099D6", chapa:"#2D7A4F",
};

const makeTheme = (dark) => ({
  bg:         dark ? "#0D1B2A"                  : T.offWhite,
  surface:    dark ? T.navyLight                : "#fff",
  surfaceAlt: dark ? T.navySub                  : "#F8FAFB",
  border:     dark ? "rgba(255,255,255,0.08)"   : T.grayLight,
  text:       dark ? "#F0F4F8"                  : T.navy,
  textSec:    dark ? "#8892A4"                  : T.gray,
  textMuted:  dark ? "#5A6580"                  : "#A0AAB8",
  inputBg:    dark ? T.navySub                  : "#fff",
  shadow:     dark ? "0 4px 24px rgba(0,0,0,.4)": "0 4px 24px rgba(10,22,40,.08)",
  shadowLg:   dark ? "0 12px 48px rgba(0,0,0,.5)":"0 12px 48px rgba(10,22,40,.14)",
  overlay:    dark ? "rgba(0,0,0,.75)"          : "rgba(10,22,40,.72)",
});

// ─── CONTEXT ──────────────────────────────────────────────────────────────────
const Ctx = createContext(null);
const useApp = () => useContext(Ctx);

// ─── SUBSCRIPTION SYSTEM ──────────────────────────────────────────────────────
// SQL Schema for reference (displayed in UI):
const SQL_SCHEMA = `-- EthioJobsConnect Subscription Schema
-- Run in your Supabase SQL Editor

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  phone TEXT,
  city TEXT DEFAULT 'Addis Ababa',
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL,           -- 'free_trial' | 'seeker_pro' | 'employer_basic' | 'employer_pro'
  status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'expired' | 'cancelled'
  trial_start TIMESTAMPTZ DEFAULT now(),
  trial_end TIMESTAMPTZ DEFAULT (now() + INTERVAL '14 days'),
  paid_start TIMESTAMPTZ,
  paid_end TIMESTAMPTZ,
  amount_etb NUMERIC(10,2) DEFAULT 0,
  payment_ref TEXT,
  payment_method TEXT,             -- 'cbe' | 'telebirr' | 'chapa'
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Auto-update updated_at
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER subscriptions_updated_at
  BEFORE UPDATE ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- View: check if user has active access
CREATE VIEW active_subscriptions AS
SELECT
  u.id AS user_id,
  u.email,
  u.name,
  s.plan_id,
  s.status,
  CASE
    WHEN s.plan_id = 'free_trial' AND now() <= s.trial_end THEN true
    WHEN s.plan_id != 'free_trial' AND s.status = 'active'
         AND (s.paid_end IS NULL OR now() <= s.paid_end) THEN true
    ELSE false
  END AS has_access,
  s.trial_end,
  s.paid_end
FROM users u
JOIN subscriptions s ON s.user_id = u.id
ORDER BY s.created_at DESC;

-- Insert free trial when user registers:
-- INSERT INTO subscriptions (user_id, plan_id) VALUES ($user_id, 'free_trial');

-- Row-Level Security (enable in Supabase dashboard)
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users see own subs" ON subscriptions
  FOR SELECT USING (auth.uid() = user_id);`;

// ─── SUBSCRIPTION LOGIC (client-side simulation) ──────────────────────────────
function getSubscriptionState(user) {
  if (!user) return { hasAccess: false, plan: null, daysLeft: 0, isTrialActive: false, isExpired: false };
  const now = Date.now();
  const trialEnd = user.trialStart + 14 * 24 * 60 * 60 * 1000;
  const daysLeft = Math.max(0, Math.ceil((trialEnd - now) / (24 * 60 * 60 * 1000)));
  if (user.paidPlan) {
    return { hasAccess: true, plan: user.paidPlan, daysLeft: null, isTrialActive: false, isExpired: false, isPaid: true };
  }
  if (now <= trialEnd) {
    return { hasAccess: true, plan: "free_trial", daysLeft, isTrialActive: true, isExpired: false };
  }
  return { hasAccess: false, plan: "expired", daysLeft: 0, isTrialActive: false, isExpired: true };
}

// ─── JOB SOURCES ──────────────────────────────────────────────────────────────
const JOB_SOURCES = [
  { id: "ethiojobs",   name: "EthioJobs.net",    url: "https://ethiojobs.net",     icon: "🇪🇹", active: true },
  { id: "jobsinaddis", name: "JobsInAddis",       url: "https://jobsinaddis.com",   icon: "🏙️", active: true },
  { id: "linkedin",    name: "LinkedIn Ethiopia", url: "https://linkedin.com/jobs", icon: "💼", active: true },
  { id: "telegram",    name: "ET Job Channels",   url: "https://t.me/ethiopiajobs", icon: "📱", active: true },
  { id: "hahu",        name: "Hahu Jobs",         url: "https://hahu.jobs",         icon: "🌍", active: true },
  { id: "addiszemen",  name: "Addis Zemen",       url: "https://addiszemen.com",    icon: "📰", active: false },
];

// ─── STATIC SEED DATA ─────────────────────────────────────────────────────────
const SEED_JOBS = [
  {id:1,title:"Senior Software Engineer",company:"Safaricom Ethiopia",location:"Addis Ababa",salary_min:45000,salary_max:65000,type:"Full-time",category:"Technology",logo:"SE",color:T.green,posted_at:"2025-06-22",applicants:48,featured:true,remote:false,verified:true,skills:["Node.js","PostgreSQL","Docker"],description:"Lead backend services for our growing mobile money platform.",source:"ethiojobs"},
  {id:2,title:"Marketing Manager",company:"Ethio Telecom",location:"Addis Ababa",salary_min:35000,salary_max:50000,type:"Full-time",category:"Marketing",logo:"ET",color:T.red,posted_at:"2025-06-23",applicants:92,featured:true,remote:false,verified:true,skills:["Brand Strategy","Digital Marketing","Amharic"],description:"Drive telecom brand awareness across Ethiopia.",source:"linkedin"},
  {id:3,title:"Financial Analyst",company:"Commercial Bank of Ethiopia",location:"Addis Ababa",salary_min:30000,salary_max:42000,type:"Full-time",category:"Finance",logo:"CB",color:T.cbe,posted_at:"2025-06-21",applicants:67,featured:false,remote:false,verified:true,skills:["Excel","Financial Modeling","IFRS"],description:"Support investment decisions through financial modeling.",source:"ethiojobs"},
  {id:4,title:"UX / UI Designer",company:"Ride Ethiopia",location:"Remote",salary_min:28000,salary_max:38000,type:"Full-time",category:"Design",logo:"RE",color:T.green,posted_at:"2025-06-23",applicants:23,featured:false,remote:true,verified:false,skills:["Figma","User Research","Prototyping"],description:"Design intuitive ride-hailing experiences.",source:"hahu"},
  {id:5,title:"Data Scientist",company:"iCog Labs",location:"Addis Ababa",salary_min:50000,salary_max:75000,type:"Full-time",category:"Technology",logo:"iC",color:T.navyMid,posted_at:"2025-06-17",applicants:34,featured:true,remote:true,verified:true,skills:["Python","TensorFlow","NLP"],description:"Apply machine learning to challenging African NLP problems.",source:"linkedin"},
  {id:6,title:"HR Specialist",company:"Haile & Alem Intl",location:"Bahir Dar",salary_min:22000,salary_max:30000,type:"Full-time",category:"HR",logo:"HA",color:T.red,posted_at:"2025-06-22",applicants:55,featured:false,remote:false,verified:true,skills:["HRIS","Recruitment","Labor Law"],description:"Lead recruitment for 500+ employee hotel chain.",source:"jobsinaddis"},
  {id:7,title:"Civil Engineer",company:"CRBC Ethiopia",location:"Hawassa",salary_min:38000,salary_max:55000,type:"Full-time",category:"Engineering",logo:"CR",color:T.navy,posted_at:"2025-06-20",applicants:29,featured:false,remote:false,verified:true,skills:["AutoCAD","Structural Analysis"],description:"Oversee construction of major infrastructure projects.",source:"ethiojobs"},
  {id:8,title:"Content Creator",company:"EthioTube Media",location:"Addis Ababa",salary_min:18000,salary_max:25000,type:"Part-time",category:"Media",logo:"EM",color:T.green,posted_at:"2025-06-24",applicants:11,featured:false,remote:true,verified:false,skills:["Video Editing","Amharic"],description:"Create viral content for Ethiopia's fastest-growing streaming platform.",source:"telegram"},
  {id:9,title:"Nurse Practitioner",company:"St. Paul's Hospital",location:"Addis Ababa",salary_min:25000,salary_max:36000,type:"Full-time",category:"Healthcare",logo:"SP",color:T.teal,posted_at:"2025-06-23",applicants:19,featured:false,remote:false,verified:true,skills:["Patient Care","Emergency Care"],description:"Provide primary care at a leading referral hospital.",source:"hahu"},
  {id:10,title:"Secondary Math Teacher",company:"Gullele Abo School",location:"Addis Ababa",salary_min:16000,salary_max:22000,type:"Full-time",category:"Education",logo:"GA",color:T.purple,posted_at:"2025-06-21",applicants:8,featured:false,remote:false,verified:true,skills:["Mathematics","Curriculum Design"],description:"Inspire the next generation of Ethiopian mathematicians.",source:"ethiojobs"},
];

const CATEGORIES = [
  {name:"Technology",count:342,icon:"💻"},{name:"Finance",count:218,icon:"💰"},
  {name:"Marketing",count:195,icon:"📣"},{name:"Engineering",count:287,icon:"⚙️"},
  {name:"Healthcare",count:156,icon:"🏥"},{name:"Education",count:203,icon:"📚"},
  {name:"Design",count:89,icon:"🎨"},{name:"HR",count:112,icon:"👥"},
  {name:"Media",count:74,icon:"🎬"},
];

const PLANS = [
  {id:"seeker_pro",role:"seeker",name:"Job Seeker Pro",price:299,period:"month",badge:null,color:T.green,
    features:["Unlimited applications","AI CV Review & ATS Score","Cover Letter Generator","Interview Practice AI","Priority profile visibility","Real-time tracking","Email & SMS alerts","Live job feed from all sources"]},
  {id:"employer_basic",role:"employer",name:"Employer Basic",price:1499,period:"month",badge:"POPULAR",color:T.navyMid,
    features:["5 active job postings","View all applicants","Applicant filtering","Basic analytics","Email support","Company profile page"]},
  {id:"employer_pro",role:"employer",name:"Employer Pro",price:3499,period:"month",badge:"BEST VALUE",color:T.green,
    features:["Unlimited job postings","Featured placement","AI candidate matching","Full analytics","Priority support","Verified badge","Bulk CV export"]},
  {id:"employer_enterprise",role:"employer",name:"Enterprise",price:9999,period:"month",badge:"ENTERPRISE",color:T.purple,
    features:["Everything in Pro","Dedicated account manager","Custom branding","API access","99.9% SLA","Quarterly talent reports","SSO / SAML"]},
];

const PAYMENT_METHODS = {
  cbe:     {name:"CBE Bank Transfer",icon:"🏦",color:T.cbe,    detail:"Acc: 1000442861009 · EthioJobs Connect PLC"},
  telebirr:{name:"Telebirr",         icon:"📱",color:T.telebirr,detail:"0917679292 · EthioJobs Connect"},
  chapa:   {name:"Chapa",            icon:"⚡",color:T.chapa,   detail:"Secure checkout via Chapa"},
};

const STATUS_CFG = {
  Interview:  {bg:"#E8F5E9",text:"#078930",dot:"#078930"},
  Shortlisted:{bg:"#E3F2FD",text:"#1565C0",dot:"#1565C0"},
  Pending:    {bg:"#FFF8E1",text:"#F57F17",dot:"#F57F17"},
  Viewed:     {bg:"#F3E5F5",text:"#6A1B9A",dot:"#6A1B9A"},
  Rejected:   {bg:"#FFEBEE",text:"#DA121A",dot:"#DA121A"},
  Accepted:   {bg:"#E8F5E9",text:"#1B5E20",dot:"#1B5E20"},
};

const SAMPLE_APPLICATIONS = [
  {id:"a1",job_id:1,company:"Safaricom Ethiopia",role:"Senior Software Engineer",status:"Interview",date:"2025-06-20",logo:"SE",color:T.green},
  {id:"a2",job_id:2,company:"Ethio Telecom",role:"Marketing Manager",status:"Shortlisted",date:"2025-06-18",logo:"ET",color:T.red},
  {id:"a3",job_id:5,company:"iCog Labs",role:"Data Scientist",status:"Pending",date:"2025-06-15",logo:"iC",color:T.navyMid},
];

const NOTIFICATIONS = [
  {id:"n1",type:"interview",message:"Interview scheduled for Senior Software Engineer at Safaricom",time:"2h ago",read:false},
  {id:"n2",type:"shortlist",message:"You've been shortlisted at Ethio Telecom!",time:"1d ago",read:false},
  {id:"n3",type:"job",message:"10 new Data Science roles matching your profile",time:"3d ago",read:true},
];

// ─── UTILITIES ────────────────────────────────────────────────────────────────
const delay   = ms => new Promise(r => setTimeout(r, ms));
const fmtMoney = (n) => "ETB " + Number(n).toLocaleString();
const fmtDate  = (iso) => new Date(iso).toLocaleDateString("en-ET",{day:"2-digit",month:"short",year:"numeric"});
const timeAgo  = (iso) => { const h=Math.floor((Date.now()-new Date(iso))/36e5); return h<1?"Just now":h<24?`${h}h ago`:h<168?`${Math.floor(h/24)}d ago`:fmtDate(iso); };
const genRef   = () => "ETJ-"+Date.now().toString(36).toUpperCase()+"-"+Math.random().toString(36).substr(2,5).toUpperCase();

// ─── AI CALL ─────────────────────────────────────────────────────────────────
async function callAI(messages, system="You are a helpful Ethiopian career assistant.", useWebSearch=false) {
  const body = {
    model:"claude-sonnet-4-6",
    max_tokens:1000,
    system,
    messages,
  };
  if (useWebSearch) {
    body.tools = [{ type: "web_search_20250305", name: "web_search" }];
  }
  const res = await fetch("https://api.anthropic.com/v1/messages",{
    method:"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify(body),
  });
  if(!res.ok) throw new Error(`AI error ${res.status}`);
  const d = await res.json();
  return d.content?.map(c=>c.text||"").filter(Boolean).join("")||"";
}

// ─── LIVE JOB SCRAPER (AI-powered) ────────────────────────────────────────────
async function fetchLiveJobs(query, category, activeSources) {
  const sourceNames = JOB_SOURCES.filter(s => activeSources.includes(s.id)).map(s => s.name).join(", ");
  const prompt = `Search for current job vacancies in Ethiopia${query ? ` for "${query}"` : ""}${category ? ` in ${category}` : ""}. 
Look across Ethiopian job boards including EthioJobs.net, Hahu Jobs, JobsInAddis, and LinkedIn Ethiopia.

Return ONLY a JSON array (no markdown) of up to 8 jobs with this exact structure:
[{
  "title": "Job Title",
  "company": "Company Name",
  "location": "City, Ethiopia",
  "salary_min": 25000,
  "salary_max": 40000,
  "type": "Full-time",
  "category": "Technology",
  "skills": ["Skill1", "Skill2"],
  "description": "Brief 1-2 sentence description",
  "source": "ethiojobs",
  "posted_at": "2025-06-28",
  "remote": false,
  "verified": true,
  "featured": false
}]

Use realistic Ethiopian salary ranges in ETB. Source values: ethiojobs, linkedin, hahu, jobsinaddis, telegram.`;

  const raw = await callAI(
    [{role:"user", content:prompt}],
    "You are a job search assistant with access to Ethiopian job boards. Return only valid JSON arrays.",
    true
  );

  try {
    const cleaned = raw.replace(/```json?|```/g,"").trim();
    const start = cleaned.indexOf("[");
    const end = cleaned.lastIndexOf("]");
    if (start === -1 || end === -1) throw new Error("No JSON array found");
    const jobs = JSON.parse(cleaned.slice(start, end+1));
    return jobs.map((j, i) => ({
      ...j,
      id: `live_${Date.now()}_${i}`,
      logo: j.company?.slice(0,2).toUpperCase() || "??",
      color: [T.green, T.navyMid, T.red, T.teal, T.purple, T.orange][i % 6],
      applicants: Math.floor(Math.random()*80)+5,
      isLive: true,
    }));
  } catch {
    return [];
  }
}

function useDebounce(v,ms=300){const[d,setD]=useState(v);useEffect(()=>{const t=setTimeout(()=>setD(v),ms);return()=>clearTimeout(t);},[v,ms]);return d;}

// ─── ATOMS ────────────────────────────────────────────────────────────────────
const Spinner = ({size=16,color="#fff"}) => (
  <span style={{width:size,height:size,border:`2px solid ${color}30`,borderTop:`2px solid ${color}`,borderRadius:"50%",display:"inline-block",animation:"spin .7s linear infinite",flexShrink:0}}/>
);

const Chip = memo(({children,color=T.green,bg,style={}}) => (
  <span style={{display:"inline-flex",alignItems:"center",gap:4,background:bg||color+"18",color,borderRadius:20,padding:"2px 10px",fontSize:11,fontWeight:700,letterSpacing:.3,...style}}>{children}</span>
));

const Btn = memo(({children,onClick,variant="primary",size="md",loading:l,disabled,style={}}) => {
  const sz={sm:"6px 13px",md:"10px 20px",lg:"12px 26px"};
  const v={
    primary:{background:`linear-gradient(135deg,${T.green},${T.greenDark})`,color:"#fff",border:"none"},
    secondary:{background:"transparent",color:T.green,border:`1.5px solid ${T.green}`},
    ghost:{background:"transparent",color:T.gray,border:`1px solid ${T.grayLight}`},
    navy:{background:`linear-gradient(135deg,${T.navy},${T.navyMid})`,color:"#fff",border:"none"},
    danger:{background:`linear-gradient(135deg,${T.red},#A00)`,color:"#fff",border:"none"},
  };
  return <button onClick={onClick} disabled={disabled||l} style={{...v[variant],padding:sz[size],borderRadius:10,fontSize:size==="sm"?12:size==="lg"?14:13,fontWeight:700,cursor:disabled||l?"not-allowed":"pointer",opacity:disabled?.55:1,transition:"all .18s",display:"inline-flex",alignItems:"center",gap:6,fontFamily:"inherit",...style}}>{l&&<Spinner size={13}/>}{children}</button>;
});

const Avatar = memo(({name="?",size=36,style={}}) => {
  const i=name.split(" ").map(n=>n[0]).slice(0,2).join("").toUpperCase()||"?";
  return <div style={{width:size,height:size,borderRadius:"50%",background:`linear-gradient(135deg,${T.green},${T.yellow})`,display:"flex",alignItems:"center",justifyContent:"center",fontWeight:900,color:T.navy,fontSize:size*.33,flexShrink:0,...style}}>{i}</div>;
});

const StatusBadge = memo(({status}) => {
  const c=STATUS_CFG[status]||{bg:T.grayLight,text:T.gray,dot:T.gray};
  return <span style={{display:"inline-flex",alignItems:"center",gap:5,background:c.bg,color:c.text,borderRadius:20,padding:"3px 10px",fontSize:11,fontWeight:700}}><span style={{width:6,height:6,borderRadius:"50%",background:c.dot}}/>{status}</span>;
});

function Card({children,style={},onClick,hover=false}){
  const {th}=useApp();
  const[h,setH]=useState(false);
  return <div onClick={onClick} onMouseEnter={()=>hover&&setH(true)} onMouseLeave={()=>hover&&setH(false)} style={{background:th.surface,borderRadius:16,border:`1px solid ${h?T.green+"55":th.border}`,boxShadow:h?`0 4px 24px ${T.green}15`:th.shadow,transition:"all .2s",overflow:"hidden",cursor:onClick?"pointer":"default",...style}}>{children}</div>;
}

function Input({label,error,...props}){
  const{th}=useApp();
  return <div style={{display:"flex",flexDirection:"column",gap:5}}>
    {label&&<label style={{fontSize:12,fontWeight:700,color:th.textSec}}>{label}</label>}
    <input {...props} style={{width:"100%",padding:"9px 13px",borderRadius:9,border:`1.5px solid ${error?T.red:th.border}`,background:th.inputBg,color:th.text,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"inherit",...props.style}}/>
    {error&&<span style={{fontSize:11,color:T.red}}>{error}</span>}
  </div>;
}

const Toast = memo(({message,type,onClose})=>{
  const col={success:T.green,error:T.red,info:T.navyMid,warning:T.orange}[type]||T.green;
  useEffect(()=>{const t=setTimeout(onClose,3800);return()=>clearTimeout(t);},[]);
  return <div style={{background:col,color:"#fff",borderRadius:12,padding:"10px 18px",fontSize:13,fontWeight:600,boxShadow:"0 4px 20px rgba(0,0,0,.25)",display:"flex",alignItems:"center",gap:10,minWidth:220,animation:"slideIn .25s ease",cursor:"pointer"}} onClick={onClose}>{message}</div>;
});

function Overlay({children,onClose}){
  const{th}=useApp();
  return <div style={{position:"fixed",inset:0,background:th.overlay,zIndex:2000,display:"flex",alignItems:"center",justifyContent:"center",padding:16}} onClick={e=>{if(e.target===e.currentTarget)onClose?.();}}>
    <div style={{background:th.surface,borderRadius:20,width:"100%",maxWidth:480,maxHeight:"90vh",overflow:"auto",boxShadow:th.shadowLg,display:"flex",flexDirection:"column",gap:18,padding:26}}>
      {children}
    </div>
  </div>;
}

// ─── PAYWALL GATE ─────────────────────────────────────────────────────────────
function PaywallGate({ children, feature = "this feature", minimal = false }) {
  const { subState, setNav, user, setShowAuth } = useApp();
  if (subState?.hasAccess) return children;

  if (minimal) {
    return (
      <div style={{
        position:"relative", overflow:"hidden", borderRadius:12,
        filter:"blur(3px) brightness(0.7)", pointerEvents:"none", userSelect:"none"
      }}>
        {children}
      </div>
    );
  }

  return (
    <div style={{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:"48px 24px",gap:16,textAlign:"center"}}>
      <div style={{fontSize:48}}>🔒</div>
      <div style={{fontSize:22,fontWeight:900,color:"#0A1628"}}>
        {subState?.isExpired ? "Free Trial Ended" : "Subscribe to Continue"}
      </div>
      <div style={{fontSize:14,color:T.gray,maxWidth:340,lineHeight:1.6}}>
        {subState?.isExpired
          ? `Your 14-day free trial has expired. Subscribe to keep using ${feature}.`
          : `${feature} requires a subscription. Start your free 14-day trial today — no payment needed.`}
      </div>
      <div style={{display:"flex",gap:10,flexWrap:"wrap",justifyContent:"center"}}>
        {!user && (
          <Btn onClick={() => setShowAuth("register")}>Start Free Trial →</Btn>
        )}
        <Btn variant={user?"primary":"secondary"} onClick={() => setNav("pricing")}>
          {subState?.isExpired ? "Choose a Plan" : "View Plans"}
        </Btn>
      </div>
    </div>
  );
}

// ─── TRIAL BANNER ─────────────────────────────────────────────────────────────
function TrialBanner() {
  const { subState, setNav, th } = useApp();
  const [dismissed, setDismissed] = useState(false);
  if (!subState?.isTrialActive || dismissed) return null;

  const urgency = subState.daysLeft <= 3;
  return (
    <div style={{
      background: urgency
        ? `linear-gradient(135deg,${T.orange},${T.red})`
        : `linear-gradient(135deg,${T.green},${T.greenDark})`,
      color:"#fff", padding:"10px 20px",
      display:"flex", alignItems:"center", justifyContent:"space-between",
      fontSize:13, fontWeight:600, gap:10, flexWrap:"wrap",
    }}>
      <span>
        {urgency ? "⚠️" : "🎉"} Free trial: <strong>{subState.daysLeft} day{subState.daysLeft!==1?"s":""} left</strong>
        {urgency ? " — Upgrade now to keep access!" : " — Enjoy full access, no credit card needed."}
      </span>
      <div style={{display:"flex",gap:8,alignItems:"center"}}>
        <button onClick={() => setNav("pricing")} style={{
          background:"rgba(255,255,255,.25)",border:"1.5px solid rgba(255,255,255,.6)",
          color:"#fff",borderRadius:8,padding:"4px 14px",fontSize:12,fontWeight:800,cursor:"pointer",fontFamily:"inherit"
        }}>Upgrade →</button>
        <button onClick={() => setDismissed(true)} style={{background:"none",border:"none",color:"rgba(255,255,255,.7)",cursor:"pointer",fontSize:16}}>✕</button>
      </div>
    </div>
  );
}

// ─── AUTH MODAL ───────────────────────────────────────────────────────────────
function AuthModal({mode,onClose,onAuth}){
  const{th,toast}=useApp();
  const[m,setM]=useState(mode);
  const[email,setEmail]=useState("");
  const[pass,setPass]=useState("");
  const[name,setName]=useState("");
  const[loading,setLoading]=useState(false);
  const[err,setErr]=useState("");

  const submit=async()=>{
    if(!email||!pass||(m==="register"&&!name)){setErr("Please fill all fields.");return;}
    setLoading(true);setErr("");
    await delay(900);
    const now = Date.now();
    const user = {
      id:"u_"+now,
      name: m==="register" ? name : email.split("@")[0],
      email,
      trialStart: now,
      paidPlan: null,
    };
    toast(m==="register"
      ? `Welcome, ${user.name}! Your free 14-day trial has started 🎉`
      : `Welcome back, ${user.name}!`,
      "success"
    );
    onAuth(user);
    setLoading(false);
  };

  return <Overlay onClose={onClose}>
    <div style={{textAlign:"center"}}>
      <div style={{width:48,height:48,borderRadius:13,background:`linear-gradient(135deg,${T.green},${T.greenDark})`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:22,margin:"0 auto 12px"}}>🔑</div>
      <div style={{fontSize:20,fontWeight:900,color:th.text}}>{m==="register"?"Create Account":"Sign In"}</div>
      {m==="register"&&<div style={{fontSize:12,color:T.green,fontWeight:700,marginTop:4}}>✓ Free 14-day trial — no payment needed</div>}
    </div>
    <div style={{display:"flex",flexDirection:"column",gap:12}}>
      {m==="register"&&<Input label="Full Name" value={name} onChange={e=>setName(e.target.value)} placeholder="Abebe Birru"/>}
      <Input label="Email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@email.com" type="email"/>
      <Input label="Password" value={pass} onChange={e=>setPass(e.target.value)} placeholder="••••••••" type="password"/>
      {err&&<div style={{fontSize:12,color:T.red,background:T.redLight,borderRadius:8,padding:"7px 11px"}}>{err}</div>}
      <Btn onClick={submit} loading={loading} size="lg" style={{justifyContent:"center"}}>
        {m==="register"?"Start Free Trial →":"Sign In →"}
      </Btn>
    </div>
    <div style={{textAlign:"center",fontSize:12,color:th.textSec}}>
      {m==="register"?"Already have an account? ":"Don't have an account? "}
      <button onClick={()=>{setM(m==="register"?"login":"register");setErr("");}} style={{background:"none",border:"none",color:T.green,fontWeight:700,cursor:"pointer",fontSize:12,fontFamily:"inherit"}}>
        {m==="register"?"Sign In":"Create Account (Free Trial)"}
      </button>
    </div>
  </Overlay>;
}

// ─── PAYMENT MODAL ────────────────────────────────────────────────────────────
function PaymentModal({plan,onClose,onSuccess}){
  const{th,toast}=useApp();
  const[step,setStep]=useState(1);
  const[method,setMethod]=useState(null);
  const[name,setName]=useState("");
  const[txId,setTxId]=useState("");
  const[loading,setLoading]=useState(false);
  const txRef=useRef(genRef());

  const submit=async()=>{
    if(!name||!txId){toast("Fill all fields","error");return;}
    setLoading(true);
    await delay(1400);
    const rec={id:"tx_"+Date.now(),plan:plan.name,planId:plan.id,amount:plan.price,method,ref:txRef.current,date:new Date().toISOString(),status:"Pending Verification"};
    toast("Payment submitted! We'll verify within 30 minutes ✓","success");
    onSuccess(rec);
    setLoading(false);
  };

  return <Overlay onClose={onClose}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
      <div style={{fontWeight:900,fontSize:18,color:th.text}}>{plan.name}</div>
      <button onClick={onClose} style={{background:th.surfaceAlt,border:`1px solid ${th.border}`,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:16}}>✕</button>
    </div>
    <div style={{display:"flex",gap:7}}>
      {[1,2,3].map(i=><div key={i} style={{flex:1,height:4,borderRadius:4,background:step>=i?T.green:th.border,transition:"background .3s"}}/>)}
    </div>

    {step===1&&<>
      <div style={{fontWeight:800,fontSize:14,color:th.text}}>Choose Payment Method</div>
      {Object.entries(PAYMENT_METHODS).map(([k,m])=>(
        <div key={k} onClick={()=>setMethod(k)} style={{border:`2px solid ${method===k?m.color:th.border}`,borderRadius:12,padding:"13px 16px",cursor:"pointer",display:"flex",alignItems:"center",gap:12,transition:"all .15s",background:method===k?m.color+"0D":"none"}}>
          <span style={{fontSize:22}}>{m.icon}</span>
          <div><div style={{fontWeight:700,fontSize:13,color:th.text}}>{m.name}</div><div style={{fontSize:11,color:th.textSec}}>{m.detail}</div></div>
          {method===k&&<span style={{marginLeft:"auto",color:m.color,fontSize:18}}>✓</span>}
        </div>
      ))}
      <Btn onClick={()=>{if(!method){toast("Select a payment method","error");return;}setStep(2);}} size="lg" style={{justifyContent:"center"}}>Continue →</Btn>
    </>}

    {step===2&&<>
      <div style={{fontWeight:800,fontSize:14,color:th.text}}>Transfer Details</div>
      {method&&<div style={{background:PAYMENT_METHODS[method].color+"12",border:`1.5px solid ${PAYMENT_METHODS[method].color}`,borderRadius:12,padding:"13px 16px"}}>
        <div style={{fontWeight:800,color:PAYMENT_METHODS[method].color,fontSize:13}}>{PAYMENT_METHODS[method].name}</div>
        <div style={{fontSize:12,color:th.text,marginTop:4}}>{PAYMENT_METHODS[method].detail}</div>
        <div style={{fontSize:18,fontWeight:900,color:th.text,marginTop:8}}>ETB {plan.price.toLocaleString()}</div>
      </div>}
      <div style={{background:"#FEF3C7",border:"1px solid #D97706",borderRadius:10,padding:"9px 13px",fontSize:12,color:"#92400E"}}>⚠️ Include reference <strong>{txRef.current}</strong> in your payment note.</div>
      <div style={{display:"flex",gap:8}}>
        <Btn variant="ghost" onClick={()=>setStep(1)} style={{flex:1,justifyContent:"center"}}>← Back</Btn>
        <Btn onClick={()=>setStep(3)} size="lg" style={{flex:2,justifyContent:"center"}}>I've Paid →</Btn>
      </div>
    </>}

    {step===3&&<>
      <div style={{fontWeight:800,fontSize:14,color:th.text}}>Submit Payment Proof</div>
      <Input label="Your Full Name *" placeholder="As it appears on the transfer" value={name} onChange={e=>setName(e.target.value)}/>
      <Input label="Transaction ID *" placeholder="From your bank/Telebirr receipt" value={txId} onChange={e=>setTxId(e.target.value)}/>
      <div style={{background:T.greenLight,borderRadius:10,padding:"9px 13px",fontSize:12,color:T.greenDark}}>✅ Verification within 30 minutes (8am–8pm EAT).</div>
      <div style={{display:"flex",gap:8}}>
        <Btn variant="ghost" onClick={()=>setStep(2)} style={{flex:1,justifyContent:"center"}}>← Back</Btn>
        <Btn onClick={submit} loading={loading} size="lg" style={{flex:2,justifyContent:"center"}}>Submit ✓</Btn>
      </div>
    </>}
  </Overlay>;
}

// ─── JOB CARD ─────────────────────────────────────────────────────────────────
function JobCard({job,onApply,compact=false}){
  const{th,toggleSave,savedJobs,subState}=useApp();
  const saved=savedJobs.has(job.id);
  const src=JOB_SOURCES.find(s=>s.id===job.source);
  return <Card hover style={{padding:compact?"13px 16px":"18px 20px"}}>
    <div style={{display:"flex",gap:13,alignItems:"flex-start"}}>
      <div style={{width:42,height:42,borderRadius:11,background:job.color+"20",display:"flex",alignItems:"center",justifyContent:"center",fontWeight:900,color:job.color,fontSize:14,flexShrink:0,border:`1.5px solid ${job.color}30`}}>{job.logo}</div>
      <div style={{flex:1,minWidth:0}}>
        <div style={{display:"flex",alignItems:"flex-start",gap:6,flexWrap:"wrap"}}>
          <div style={{fontWeight:800,fontSize:14,color:th.text,flex:1}}>{job.title}</div>
          {job.featured&&<Chip color={T.yellow} style={{fontSize:9}}>⭐ FEATURED</Chip>}
          {job.isLive&&<Chip color={T.teal} style={{fontSize:9}}>🔴 LIVE</Chip>}
        </div>
        <div style={{fontSize:12,color:th.textSec,marginTop:2}}>{job.company}</div>
        <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:6}}>
          <span style={{fontSize:11,color:th.textMuted}}>📍 {job.location}</span>
          <span style={{fontSize:11,color:th.textMuted}}>💼 {job.type}</span>
          {job.remote&&<Chip color={T.teal} style={{fontSize:9}}>Remote</Chip>}
          {job.verified&&<Chip color={T.green} style={{fontSize:9}}>✓ Verified</Chip>}
          {src&&<span style={{fontSize:10,color:th.textMuted}}>{src.icon} {src.name}</span>}
        </div>
        <div style={{fontSize:12,fontWeight:700,color:T.green,marginTop:6}}>
          {job.salary_min && job.salary_max ? `${fmtMoney(job.salary_min)} – ${fmtMoney(job.salary_max)}` : "Salary not disclosed"}
        </div>
        {!compact&&<div style={{fontSize:12,color:th.textSec,marginTop:6,lineHeight:1.5}}>{job.description}</div>}
        {!compact&&job.skills&&<div style={{display:"flex",gap:5,flexWrap:"wrap",marginTop:8}}>
          {job.skills.map(s=><Chip key={s} color={T.navyMid} style={{fontSize:10}}>{s}</Chip>)}
        </div>}
      </div>
    </div>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:13,paddingTop:11,borderTop:`1px solid ${th.border}`}}>
      <span style={{fontSize:11,color:th.textMuted}}>👥 {job.applicants} applicants · {timeAgo(job.posted_at)}</span>
      <div style={{display:"flex",gap:7}}>
        <button onClick={()=>toggleSave(job.id)} style={{background:"none",border:`1px solid ${th.border}`,borderRadius:8,padding:"5px 9px",cursor:"pointer",fontSize:15,color:saved?T.red:th.textMuted}}>
          {saved?"♥":"♡"}
        </button>
        <Btn size="sm" onClick={()=>onApply(job)} disabled={!subState?.hasAccess}>
          {subState?.hasAccess ? "Apply Now" : "🔒 Subscribe"}
        </Btn>
      </div>
    </div>
  </Card>;
}

// ─── LIVE JOBS PAGE ───────────────────────────────────────────────────────────
function JobsPage(){
  const{th,subState,setNav,toast}=useApp();
  const[query,setQuery]=useState("");
  const[cat,setCat]=useState("");
  const[type,setType]=useState("");
  const[jobs,setJobs]=useState(SEED_JOBS);
  const[liveJobs,setLiveJobs]=useState([]);
  const[loading,setLoading]=useState(false);
  const[activeSources,setActiveSources]=useState(JOB_SOURCES.filter(s=>s.active).map(s=>s.id));
  const[lastFetch,setLastFetch]=useState(null);
  const[showSources,setShowSources]=useState(false);
  const dQuery=useDebounce(query,500);

  const allJobs=useMemo(()=>{
    const combined=[...liveJobs,...jobs];
    return combined.filter(j=>
      (!dQuery||j.title.toLowerCase().includes(dQuery.toLowerCase())||j.company.toLowerCase().includes(dQuery.toLowerCase())||j.skills?.some(s=>s.toLowerCase().includes(dQuery.toLowerCase()))
      )&&
      (!cat||j.category===cat)&&
      (!type||j.type===type)
    );
  },[jobs,liveJobs,dQuery,cat,type]);

  const fetchJobs=async()=>{
    if(!subState?.hasAccess){
      toast("Subscribe or start free trial to use live job search","error");
      return;
    }
    setLoading(true);
    try{
      const live=await fetchLiveJobs(dQuery,cat,activeSources);
      if(live.length>0){
        setLiveJobs(live);
        setLastFetch(new Date());
        toast(`Found ${live.length} live jobs ✓`,"success");
      } else {
        toast("No new live jobs found — showing database results","info");
      }
    } catch {
      toast("Live fetch failed — showing local jobs","error");
    }
    setLoading(false);
  };

  return <div style={{display:"flex",flexDirection:"column",gap:16}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",flexWrap:"wrap",gap:10}}>
      <div>
        <h2 style={{margin:"0 0 3px",fontSize:21,fontWeight:900,color:th.text}}>Find Jobs</h2>
        <div style={{fontSize:12,color:th.textSec}}>
          {liveJobs.length>0&&<span style={{color:T.teal,fontWeight:700}}>🔴 {liveJobs.length} live · </span>}
          {allJobs.length} jobs available
          {lastFetch&&<span> · Last fetched {timeAgo(lastFetch.toISOString())}</span>}
        </div>
      </div>
      <div style={{display:"flex",gap:7}}>
        <button onClick={()=>setShowSources(s=>!s)} style={{background:th.surfaceAlt,border:`1px solid ${th.border}`,borderRadius:9,padding:"7px 12px",cursor:"pointer",fontSize:12,fontWeight:700,color:th.textSec,fontFamily:"inherit"}}>
          📡 Sources ({activeSources.length})
        </button>
        <Btn onClick={fetchJobs} loading={loading} variant={subState?.hasAccess?"primary":"ghost"} size="sm">
          {loading ? "Searching…" : subState?.hasAccess ? "🔍 Fetch Live Jobs" : "🔒 Live Search"}
        </Btn>
      </div>
    </div>

    {/* Source selector */}
    {showSources&&<Card style={{padding:"14px 18px"}}>
      <div style={{fontWeight:800,fontSize:13,color:th.text,marginBottom:10}}>📡 Job Sources</div>
      <div style={{display:"flex",flexWrap:"wrap",gap:8}}>
        {JOB_SOURCES.map(s=>(
          <button key={s.id} onClick={()=>setActiveSources(prev=>prev.includes(s.id)?prev.filter(x=>x!==s.id):[...prev,s.id])} style={{
            display:"flex",alignItems:"center",gap:6,padding:"6px 13px",borderRadius:20,
            border:`2px solid ${activeSources.includes(s.id)?T.green:th.border}`,
            background:activeSources.includes(s.id)?T.greenLight:"none",
            color:activeSources.includes(s.id)?T.green:th.textSec,
            fontWeight:700,fontSize:12,cursor:"pointer",fontFamily:"inherit",
          }}>
            {s.icon} {s.name}
            {activeSources.includes(s.id)&&<span style={{fontSize:10}}>✓</span>}
          </button>
        ))}
      </div>
      <div style={{fontSize:11,color:th.textMuted,marginTop:8}}>Select sources to search when fetching live jobs</div>
    </Card>}

    {/* Search + filters */}
    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
      <div style={{flex:1,minWidth:200,position:"relative"}}>
        <span style={{position:"absolute",left:11,top:"50%",transform:"translateY(-50%)",fontSize:14,color:th.textMuted}}>🔍</span>
        <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search jobs, skills, companies…"
          style={{width:"100%",padding:"8px 12px 8px 34px",borderRadius:9,border:`1.5px solid ${th.border}`,background:th.inputBg,color:th.text,fontSize:13,outline:"none",boxSizing:"border-box",fontFamily:"inherit"}}/>
      </div>
      <select value={cat} onChange={e=>setCat(e.target.value)} style={{padding:"8px 12px",borderRadius:9,border:`1.5px solid ${th.border}`,background:th.inputBg,color:th.text,fontSize:12,fontFamily:"inherit",cursor:"pointer"}}>
        <option value="">All Categories</option>
        {CATEGORIES.map(c=><option key={c.name} value={c.name}>{c.icon} {c.name}</option>)}
      </select>
      <select value={type} onChange={e=>setType(e.target.value)} style={{padding:"8px 12px",borderRadius:9,border:`1.5px solid ${th.border}`,background:th.inputBg,color:th.text,fontSize:12,fontFamily:"inherit",cursor:"pointer"}}>
        <option value="">All Types</option>
        {["Full-time","Part-time","Contract","Internship"].map(t=><option key={t}>{t}</option>)}
      </select>
    </div>

    {/* Job list */}
    {!subState?.hasAccess && (
      <div style={{background:T.greenLight,border:`1.5px solid ${T.green}`,borderRadius:12,padding:"13px 16px",display:"flex",gap:10,alignItems:"center"}}>
        <span style={{fontSize:22}}>🔒</span>
        <div>
          <div style={{fontWeight:800,fontSize:13,color:T.greenDark}}>Subscribe to unlock live job search</div>
          <div style={{fontSize:12,color:T.green}}>Viewing {SEED_JOBS.length} sample jobs. Subscribe or start your free trial to fetch real-time listings from {JOB_SOURCES.length} sources.</div>
        </div>
        <Btn size="sm" onClick={()=>setNav("pricing")} style={{marginLeft:"auto",whiteSpace:"nowrap"}}>View Plans</Btn>
      </div>
    )}

    <div style={{display:"flex",flexDirection:"column",gap:12}}>
      {allJobs.length===0 && !loading && (
        <div style={{textAlign:"center",padding:"40px 20px",color:th.textSec}}>
          <div style={{fontSize:40,marginBottom:12}}>🔍</div>
          <div style={{fontWeight:700}}>No jobs match your search</div>
          <div style={{fontSize:13,marginTop:4}}>Try different keywords or fetch live results</div>
        </div>
      )}
      {allJobs.map(job=><JobCard key={job.id} job={job} onApply={j=>{}}/>)}
    </div>
  </div>;
}

// ─── DASHBOARD ────────────────────────────────────────────────────────────────
function Dashboard({onNav}){
  const{th,user,subState}=useApp();
  const stats=[
    {label:"Jobs Fetched Today",val:"0",icon:"🔍",color:T.green},
    {label:"Applications Sent",val:"3",icon:"📋",color:T.navyMid},
    {label:"Profile Views",val:"24",icon:"👁",color:T.teal},
    {label:"Interviews",val:"1",icon:"🎤",color:T.purple},
  ];
  return <div style={{display:"flex",flexDirection:"column",gap:20}}>
    <div>
      <h2 style={{margin:"0 0 3px",fontSize:22,fontWeight:900,color:th.text}}>
        {user?`Welcome back, ${user.name.split(" ")[0]}! 👋`:"Welcome to EthioJobs Connect 👋"}
      </h2>
      <div style={{fontSize:13,color:th.textSec}}>Your career hub for the Ethiopian job market</div>
    </div>

    {/* Subscription status card */}
    {user && subState && (
      <Card style={{padding:"16px 20px",background:subState.isExpired
        ? `linear-gradient(135deg,${T.red}15,${T.redLight})`
        : subState.isTrialActive
          ? `linear-gradient(135deg,${T.green}10,${T.greenLight})`
          : `linear-gradient(135deg,${T.navy}10,${T.navyLight}10)`
      }}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
          <div>
            <div style={{fontWeight:800,fontSize:14,color:subState.isExpired?T.red:T.green}}>
              {subState.isExpired ? "⚠️ Trial Expired" : subState.isTrialActive ? `🎉 Free Trial Active` : `✓ ${subState.plan}`}
            </div>
            <div style={{fontSize:12,color:th.textSec,marginTop:2}}>
              {subState.isTrialActive
                ? `${subState.daysLeft} day${subState.daysLeft!==1?"s":""} remaining on your free trial`
                : subState.isExpired
                  ? "Subscribe to restore access to all features"
                  : "Full access to all features"}
            </div>
          </div>
          {!subState.isPaid && (
            <Btn size="sm" variant={subState.isExpired?"danger":"secondary"} onClick={()=>onNav("pricing")}>
              {subState.isExpired ? "Renew Access" : "Upgrade Plan"}
            </Btn>
          )}
        </div>
        {subState.isTrialActive && (
          <div style={{marginTop:10}}>
            <div style={{height:6,borderRadius:4,background:th.border,overflow:"hidden"}}>
              <div style={{height:"100%",borderRadius:4,background:`linear-gradient(90deg,${T.green},${T.greenMid})`,width:`${(subState.daysLeft/14)*100}%`,transition:"width 1s"}}/>
            </div>
          </div>
        )}
      </Card>
    )}

    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(140px,1fr))",gap:12}}>
      {stats.map(s=><Card key={s.label} style={{padding:"16px 18px"}}>
        <span style={{fontSize:22}}>{s.icon}</span>
        <div style={{fontSize:26,fontWeight:900,color:s.color,marginTop:6}}>{s.val}</div>
        <div style={{fontSize:11,color:th.textSec,marginTop:2}}>{s.label}</div>
      </Card>)}
    </div>

    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:14}}>
      <Card style={{padding:"16px 18px"}}>
        <div style={{fontWeight:800,fontSize:13,color:th.text,marginBottom:12}}>Quick Actions</div>
        {[
          {label:"🔍 Search Live Jobs",id:"jobs"},
          {label:"📄 Build Your CV",id:"cv"},
          {label:"✦ AI Career Tools",id:"ai"},
          {label:"💳 View Pricing",id:"pricing"},
        ].map(a=><button key={a.id} onClick={()=>onNav(a.id)} style={{display:"block",width:"100%",textAlign:"left",padding:"8px 11px",marginBottom:5,borderRadius:8,border:`1px solid ${th.border}`,background:"none",color:th.text,cursor:"pointer",fontSize:12,fontWeight:600,fontFamily:"inherit"}}>{a.label}</button>)}
      </Card>
      <Card style={{padding:"16px 18px"}}>
        <div style={{fontWeight:800,fontSize:13,color:th.text,marginBottom:10}}>Recent Applications</div>
        {SAMPLE_APPLICATIONS.slice(0,3).map(a=><div key={a.id} style={{display:"flex",alignItems:"center",gap:9,paddingBottom:8,marginBottom:8,borderBottom:`1px solid ${th.border}`}}>
          <div style={{width:30,height:30,borderRadius:8,background:a.color+"20",display:"flex",alignItems:"center",justifyContent:"center",fontSize:10,fontWeight:900,color:a.color,flexShrink:0}}>{a.logo}</div>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontSize:11,fontWeight:700,color:th.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{a.role}</div>
            <div style={{fontSize:10,color:th.textSec}}>{a.company}</div>
          </div>
          <StatusBadge status={a.status}/>
        </div>)}
      </Card>
    </div>
  </div>;
}

// ─── PRICING PAGE ─────────────────────────────────────────────────────────────
function PricingPage({onPurchase}){
  const{th,user,subState,setShowAuth}=useApp();
  const[tab,setTab]=useState("seeker");
  const[showSQL,setShowSQL]=useState(false);

  return <div style={{display:"flex",flexDirection:"column",gap:20}}>
    <div style={{textAlign:"center"}}>
      <h2 style={{margin:"0 0 6px",fontSize:24,fontWeight:900,color:th.text}}>Simple, Transparent Pricing</h2>
      <div style={{fontSize:13,color:th.textSec}}>Start free for 14 days · No credit card required · Cancel anytime</div>
      {!user&&<div style={{marginTop:10}}>
        <Btn onClick={()=>setShowAuth("register")}>Start Free Trial →</Btn>
      </div>}
    </div>

    {/* Free Trial Banner */}
    <div style={{background:`linear-gradient(135deg,${T.green},${T.greenDark})`,borderRadius:16,padding:"20px 24px",color:"#fff",display:"flex",alignItems:"center",gap:16,flexWrap:"wrap"}}>
      <div style={{fontSize:36}}>🎉</div>
      <div style={{flex:1}}>
        <div style={{fontWeight:900,fontSize:17}}>Free 14-Day Trial</div>
        <div style={{fontSize:13,opacity:.85,marginTop:3}}>Get full access to job search, CV builder, and AI tools — completely free. No payment required to start.</div>
      </div>
      {!user&&<Btn onClick={()=>setShowAuth("register")} style={{background:"#fff",color:T.green,flexShrink:0}}>Start Free →</Btn>}
      {user&&subState?.isTrialActive&&<div style={{background:"rgba(255,255,255,.2)",borderRadius:10,padding:"8px 16px",fontSize:13,fontWeight:700}}>{subState.daysLeft} days left</div>}
    </div>

    {/* Tab */}
    <div style={{display:"flex",justifyContent:"center"}}>
      <div style={{display:"flex",gap:2,background:th.surfaceAlt,borderRadius:11,padding:4}}>
        {[["seeker","👤 Job Seekers"],["employer","🏢 Employers"]].map(([id,l])=>(
          <button key={id} onClick={()=>setTab(id)} style={{padding:"8px 20px",borderRadius:8,border:"none",background:tab===id?th.surface:"none",color:tab===id?T.green:th.textSec,fontWeight:tab===id?800:500,cursor:"pointer",fontSize:13,fontFamily:"inherit"}}>{l}</button>
        ))}
      </div>
    </div>

    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(240px,1fr))",gap:16}}>
      {PLANS.filter(p=>p.role===tab).map(plan=>(
        <Card key={plan.id} style={{padding:"22px",border:`2px solid ${plan.badge?"BEST VALUE"===plan.badge?T.green:plan.color+"44":th.border}`,position:"relative",overflow:"visible"}}>
          {plan.badge&&<div style={{position:"absolute",top:-12,left:"50%",transform:"translateX(-50%)",background:plan.color,color:"#fff",borderRadius:20,padding:"3px 14px",fontSize:11,fontWeight:900,whiteSpace:"nowrap"}}>{plan.badge}</div>}
          <div style={{fontWeight:900,fontSize:16,color:th.text,marginBottom:4}}>{plan.name}</div>
          <div style={{fontSize:28,fontWeight:900,color:plan.color}}>
            ETB {plan.price.toLocaleString()}
            <span style={{fontSize:13,fontWeight:500,color:th.textSec}}>/{plan.period}</span>
          </div>
          <div style={{height:1,background:th.border,margin:"14px 0"}}/>
          {plan.features.map(f=>(
            <div key={f} style={{display:"flex",gap:8,alignItems:"flex-start",marginBottom:7}}>
              <span style={{color:plan.color,fontSize:13,marginTop:1,flexShrink:0}}>✓</span>
              <span style={{fontSize:12,color:th.textSec}}>{f}</span>
            </div>
          ))}
          <Btn onClick={()=>onPurchase(plan)} style={{width:"100%",justifyContent:"center",marginTop:14}} variant={plan.badge==="BEST VALUE"?"primary":"secondary"}>
            {user?"Subscribe Now":"Sign Up to Subscribe"}
          </Btn>
        </Card>
      ))}
    </div>

    {/* SQL Schema */}
    <Card style={{padding:"18px 22px"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
        <div style={{fontWeight:800,fontSize:13,color:th.text}}>🗄️ Supabase SQL Schema</div>
        <button onClick={()=>setShowSQL(s=>!s)} style={{background:T.greenLight,border:"none",color:T.green,borderRadius:8,padding:"4px 12px",cursor:"pointer",fontSize:12,fontWeight:700,fontFamily:"inherit"}}>
          {showSQL?"Hide SQL":"View SQL"}
        </button>
      </div>
      <div style={{fontSize:12,color:th.textSec}}>Deploy this schema in your Supabase project to enable the full subscription system with 14-day free trial.</div>
      {showSQL&&<>
        <pre style={{background:th.bg,border:`1px solid ${th.border}`,borderRadius:10,padding:"14px 16px",fontSize:11,color:th.text,overflowX:"auto",marginTop:12,lineHeight:1.6,fontFamily:"monospace"}}>
          {SQL_SCHEMA}
        </pre>
        <div style={{marginTop:8,display:"flex",gap:8}}>
          <Chip color={T.green}>✓ Free trial built in</Chip>
          <Chip color={T.navyMid}>✓ RLS enabled</Chip>
          <Chip color={T.teal}>✓ Auto-expiry logic</Chip>
        </div>
      </>}
    </Card>
  </div>;
}

// ─── AI TOOLS PAGE ────────────────────────────────────────────────────────────
const AI_TOOLS=[
  {id:"cv",icon:"📄",title:"CV Review & ATS",desc:"Instant AI feedback + ATS compatibility score",color:T.green},
  {id:"cover",icon:"✉️",title:"Cover Letter",desc:"Tailored cover letters generated in seconds",color:T.navyMid},
  {id:"match",icon:"🎯",title:"Job Matching",desc:"AI finds jobs that fit your skills and goals",color:T.red},
  {id:"interview",icon:"🎤",title:"Interview Practice",desc:"Role-specific mock interviews with live feedback",color:T.orange},
  {id:"career",icon:"📈",title:"Career Guidance",desc:"Discover your optimal career path with AI",color:T.teal},
  {id:"skill",icon:"🔧",title:"Skill Gap Analysis",desc:"See exactly which skills to learn for your dream job",color:T.purple},
];

function AIToolsPage({onChat}){
  const{th,subState,setNav}=useApp();
  return <div style={{display:"flex",flexDirection:"column",gap:18}}>
    <div>
      <h2 style={{margin:"0 0 3px",fontSize:21,fontWeight:900,color:th.text}}>AI Career Tools</h2>
      <div style={{fontSize:12,color:th.textSec}}>Powered by Claude • Built for the Ethiopian job market</div>
    </div>
    <PaywallGate feature="AI Career Tools">
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(240px,1fr))",gap:14}}>
        {AI_TOOLS.map(t=>(
          <Card key={t.id} hover onClick={()=>onChat(t.id)} style={{padding:"20px"}}>
            <div style={{width:44,height:44,borderRadius:12,background:t.color+"18",display:"flex",alignItems:"center",justifyContent:"center",fontSize:22,marginBottom:12}}>{t.icon}</div>
            <div style={{fontWeight:800,fontSize:14,color:th.text,marginBottom:4}}>{t.title}</div>
            <div style={{fontSize:12,color:th.textSec,lineHeight:1.5}}>{t.desc}</div>
            <div style={{marginTop:12,color:t.color,fontSize:12,fontWeight:700}}>Open →</div>
          </Card>
        ))}
      </div>
    </PaywallGate>
  </div>;
}

// ─── AI CHAT ──────────────────────────────────────────────────────────────────
function AIChat({onClose,toolId}){
  const{th,user,subState}=useApp();
  const name=user?.name||"You";
  const[msgs,setMsgs]=useState([{role:"assistant",content:"Hello! 👋 I'm your AI career assistant for the Ethiopian job market. I can help with CV review, cover letters, interview prep, career guidance, and live job search. What would you like to work on?"}]);
  const[input,setInput]=useState("");
  const[loading,setLoading]=useState(false);
  const bottom=useRef(null);
  useEffect(()=>bottom.current?.scrollIntoView({behavior:"smooth"}),[msgs]);

  useEffect(()=>{
    if(toolId){
      const p={
        cv:"Please review my CV and give me an ATS score with specific improvements.",
        cover:"Help me write a tailored cover letter for a Software Engineer position.",
        interview:"Give me 5 common interview questions for a Marketing Manager role with model answers.",
        career:"I'm a junior accountant with 2 years experience. What career paths should I pursue in Ethiopia?",
        skill:"I want to become a Data Scientist. What skills do I need to learn?",
        match:"Based on a CS background and 3 years web dev, what jobs in Ethiopia match my profile?"
      };
      if(p[toolId])send(p[toolId]);
    }
  },[]);

  const send=async(text)=>{
    if(!subState?.hasAccess) return;
    const content=text||input.trim(); if(!content) return;
    setInput(""); const next=[...msgs,{role:"user",content}]; setMsgs(next); setLoading(true);
    try{
      const reply=await callAI(
        next.map(m=>({role:m.role,content:m.content})),
        "You are an expert AI career assistant specializing in the Ethiopian job market. Help with CV writing, ATS optimization, cover letters, interview preparation, career guidance, and salary advice in ETB. Be practical, encouraging, and culturally aware of Ethiopia's professional context.",
        true
      );
      setMsgs([...next,{role:"assistant",content:reply}]);
    } catch {
      setMsgs([...next,{role:"assistant",content:"I'm having trouble connecting. Please try again in a moment."}]);
    }
    setLoading(false);
  };

  return <div style={{position:"fixed",inset:0,background:th.overlay,zIndex:3000,display:"flex",alignItems:"flex-end",justifyContent:"flex-end",padding:20}}>
    <div style={{background:th.surface,borderRadius:20,width:"100%",maxWidth:420,height:"82vh",display:"flex",flexDirection:"column",boxShadow:th.shadowLg,overflow:"hidden"}}>
      <div style={{background:`linear-gradient(135deg,${T.green},${T.greenDark})`,padding:"14px 18px",display:"flex",alignItems:"center",gap:12}}>
        <div style={{width:34,height:34,borderRadius:9,background:"rgba(255,255,255,.2)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:16}}>✦</div>
        <div style={{flex:1}}><div style={{color:"#fff",fontWeight:800,fontSize:14}}>AI Career Assistant</div><div style={{color:"rgba(255,255,255,.65)",fontSize:11}}>Powered by Claude · Ethiopian job market</div></div>
        <button onClick={onClose} style={{background:"rgba(255,255,255,.15)",border:"none",color:"#fff",width:28,height:28,borderRadius:7,cursor:"pointer",fontSize:14}}>✕</button>
      </div>
      <div style={{padding:"8px 14px",borderBottom:`1px solid ${th.border}`,display:"flex",gap:5,overflowX:"auto"}}>
        {AI_TOOLS.map(t=><button key={t.id} onClick={()=>send({cv:"Review my CV and give ATS score.",cover:"Write a cover letter for a Software Engineer role.",match:"What jobs match a CS graduate with 3 years web dev?",interview:"Give me interview questions for Data Scientist role.",career:"Career path advice for a junior accountant in Ethiopia.",skill:"Skills needed to become a Data Scientist."}[t.id])} style={{background:"none",border:`1px solid ${th.border}`,color:th.textSec,borderRadius:20,padding:"3px 9px",fontSize:10,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap",fontFamily:"inherit"}}>{t.icon} {t.title}</button>)}
      </div>
      {!subState?.hasAccess ? (
        <div style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:24,gap:12,textAlign:"center"}}>
          <div style={{fontSize:40}}>🔒</div>
          <div style={{fontWeight:800,fontSize:16,color:th.text}}>AI Tools Require Subscription</div>
          <div style={{fontSize:13,color:th.textSec}}>Start your free 14-day trial to access AI career assistance.</div>
          <button onClick={onClose} style={{background:`linear-gradient(135deg,${T.green},${T.greenDark})`,color:"#fff",border:"none",borderRadius:10,padding:"10px 24px",fontWeight:800,fontSize:14,cursor:"pointer",fontFamily:"inherit"}}>View Plans</button>
        </div>
      ) : <>
        <div style={{flex:1,overflowY:"auto",padding:"14px",display:"flex",flexDirection:"column",gap:10}}>
          {msgs.map((m,i)=>(
            <div key={i} style={{display:"flex",gap:8,alignItems:"flex-start",flexDirection:m.role==="user"?"row-reverse":"row"}}>
              {m.role==="assistant"?<div style={{width:26,height:26,borderRadius:7,background:`linear-gradient(135deg,${T.green},${T.greenDark})`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,color:"#fff",flexShrink:0}}>✦</div>:<Avatar name={name} size={26}/>}
              <div style={{maxWidth:"78%",background:m.role==="user"?`linear-gradient(135deg,${T.green},${T.greenDark})`:th.surfaceAlt,color:m.role==="user"?"#fff":th.text,borderRadius:m.role==="user"?"13px 13px 3px 13px":"13px 13px 13px 3px",padding:"9px 13px",fontSize:13,lineHeight:1.6,whiteSpace:"pre-wrap"}}>{m.content}</div>
            </div>
          ))}
          {loading&&<div style={{display:"flex",gap:8,alignItems:"center"}}><div style={{width:26,height:26,borderRadius:7,background:`linear-gradient(135deg,${T.green},${T.greenDark})`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,color:"#fff"}}>✦</div><div style={{background:th.surfaceAlt,borderRadius:13,padding:"11px 14px",display:"flex",gap:4}}>{[0,1,2].map(i=><span key={i} style={{width:5,height:5,borderRadius:"50%",background:T.green,display:"inline-block",animation:`bounce 1s ${i*.2}s infinite`}}/>)}</div></div>}
          <div ref={bottom}/>
        </div>
        <div style={{padding:"10px 14px",borderTop:`1px solid ${th.border}`,display:"flex",gap:8}}>
          <input value={input} onChange={e=>setInput(e.target.value)} onKeyDown={e=>e.key==="Enter"&&!e.shiftKey&&send()} placeholder="Ask about CV, jobs, interviews…" style={{flex:1,padding:"8px 13px",borderRadius:9,border:`1.5px solid ${th.border}`,background:th.inputBg,color:th.text,fontSize:13,outline:"none",fontFamily:"inherit"}}/>
          <button onClick={()=>send()} disabled={loading||!input.trim()} style={{background:`linear-gradient(135deg,${T.green},${T.greenDark})`,border:"none",borderRadius:9,width:38,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",fontSize:15,color:"#fff",flexShrink:0}}>→</button>
        </div>
      </>}
    </div>
  </div>;
}

// ─── APPLICATIONS PAGE ────────────────────────────────────────────────────────
function ApplicationsPage(){
  const{th,applications,subState}=useApp();
  return <div style={{display:"flex",flexDirection:"column",gap:16}}>
    <h2 style={{margin:0,fontSize:21,fontWeight:900,color:th.text}}>My Applications</h2>
    <PaywallGate feature="Application Tracking">
      <div style={{display:"flex",flexDirection:"column",gap:10}}>
        {applications.map(a=>(
          <Card key={a.id} style={{padding:"16px 18px"}}>
            <div style={{display:"flex",gap:12,alignItems:"center"}}>
              <div style={{width:40,height:40,borderRadius:10,background:a.color+"20",display:"flex",alignItems:"center",justifyContent:"center",fontWeight:900,color:a.color,fontSize:13,flexShrink:0}}>{a.logo}</div>
              <div style={{flex:1}}>
                <div style={{fontWeight:800,fontSize:14,color:th.text}}>{a.role}</div>
                <div style={{fontSize:12,color:th.textSec}}>{a.company} · Applied {fmtDate(a.date)}</div>
              </div>
              <StatusBadge status={a.status}/>
            </div>
          </Card>
        ))}
      </div>
    </PaywallGate>
  </div>;
}

// ─── SAVED JOBS PAGE ──────────────────────────────────────────────────────────
function SavedPage(){
  const{th,savedJobs,subState}=useApp();
  const saved=SEED_JOBS.filter(j=>savedJobs.has(j.id));
  return <div style={{display:"flex",flexDirection:"column",gap:16}}>
    <h2 style={{margin:0,fontSize:21,fontWeight:900,color:th.text}}>Saved Jobs</h2>
    <PaywallGate feature="Saved Jobs">
      {saved.length===0
        ?<div style={{textAlign:"center",padding:"48px 20px",color:th.textSec}}><div style={{fontSize:44,marginBottom:12}}>♡</div><div style={{fontWeight:700}}>No saved jobs yet</div><div style={{fontSize:13,marginTop:4}}>Tap the heart icon on any job to save it</div></div>
        :<div style={{display:"flex",flexDirection:"column",gap:10}}>{saved.map(j=><JobCard key={j.id} job={j} onApply={()=>{}}/>)}</div>}
    </PaywallGate>
  </div>;
}

// ─── PAYMENTS PAGE ────────────────────────────────────────────────────────────
function PaymentsPage({transactions,activePlan,onGoToPricing}){
  const{th,subState,user}=useApp();
  return <div style={{display:"flex",flexDirection:"column",gap:16}}>
    <h2 style={{margin:0,fontSize:21,fontWeight:900,color:th.text}}>Payments & Subscription</h2>

    {/* Current plan */}
    <Card style={{padding:"20px 22px"}}>
      <div style={{fontWeight:800,fontSize:14,color:th.text,marginBottom:12}}>Current Plan</div>
      {!user
        ? <div style={{fontSize:13,color:th.textSec}}>Sign in to view your subscription status.</div>
        : subState?.isTrialActive
          ? <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:10}}>
              <div>
                <Chip color={T.green} style={{fontSize:12,padding:"4px 14px"}}>🎉 Free Trial</Chip>
                <div style={{fontSize:12,color:th.textSec,marginTop:6}}>{subState.daysLeft} days remaining · Expires after {14 - subState.daysLeft + subState.daysLeft} total days</div>
              </div>
              <Btn size="sm" onClick={onGoToPricing}>Upgrade Now</Btn>
            </div>
          : subState?.isPaid
            ? <Chip color={T.green}>{activePlan}</Chip>
            : <div style={{fontSize:13,color:T.red}}>No active plan. <button onClick={onGoToPricing} style={{background:"none",border:"none",color:T.green,cursor:"pointer",fontWeight:700,fontFamily:"inherit",fontSize:13}}>Subscribe now →</button></div>
      }
    </Card>

    {/* Transaction history */}
    <Card style={{padding:"20px 22px"}}>
      <div style={{fontWeight:800,fontSize:14,color:th.text,marginBottom:12}}>Transaction History</div>
      {transactions.length===0
        ?<div style={{fontSize:13,color:th.textSec}}>No transactions yet.</div>
        :transactions.map(t=>(
          <div key={t.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"11px 0",borderBottom:`1px solid ${th.border}`}}>
            <div>
              <div style={{fontWeight:700,fontSize:13,color:th.text}}>{t.plan}</div>
              <div style={{fontSize:11,color:th.textSec}}>{t.ref} · {fmtDate(t.date)}</div>
            </div>
            <div style={{textAlign:"right"}}>
              <div style={{fontWeight:800,fontSize:14,color:T.green}}>ETB {t.amount?.toLocaleString()}</div>
              <Chip color={T.orange} style={{fontSize:9}}>{t.status}</Chip>
            </div>
          </div>
        ))
      }
    </Card>
  </div>;
}

// ─── PROFILE PAGE ─────────────────────────────────────────────────────────────
function ProfilePage({user}){
  const{th,toast,subState}=useApp();
  const[editing,setEditing]=useState(false);
  const[p,setP]=useState({name:user?.name||"",email:user?.email||"",phone:"",city:"Addis Ababa",title:"",bio:"",skills:"React, Node.js, Python",langs:"Amharic — Native, English — Fluent"});
  const set=k=>e=>setP(x=>({...x,[k]:e.target.value}));
  return <div style={{display:"flex",flexDirection:"column",gap:18,maxWidth:680}}>
    <h2 style={{margin:0,fontSize:21,fontWeight:900,color:th.text}}>My Profile</h2>
    <Card style={{overflow:"hidden"}}>
      <div style={{height:88,background:`linear-gradient(135deg,${T.navy},${T.navyMid})`}}/>
      <div style={{padding:"0 22px 22px",marginTop:-42}}>
        <Avatar name={p.name||"User"} size={76} style={{border:`4px solid ${th.surface}`,marginBottom:10}}/>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",flexWrap:"wrap",gap:7}}>
          <div>
            <h3 style={{margin:"0 0 2px",fontSize:18,fontWeight:900,color:th.text}}>{p.name||"Your Name"}</h3>
            <div style={{color:T.green,fontWeight:700,fontSize:12}}>{p.title||"Add your title"}</div>
            <div style={{color:th.textSec,fontSize:11,marginTop:2}}>📍 {p.city} · ✉ {p.email}</div>
          </div>
          <div style={{display:"flex",gap:7,alignItems:"center"}}>
            {subState?.isTrialActive&&<Chip color={T.green}>Free Trial</Chip>}
            {subState?.isPaid&&<Chip color={T.green}>✓ {subState.plan}</Chip>}
            <Btn variant={editing?"primary":"secondary"} size="sm" onClick={()=>{if(editing)toast("Profile saved ✓","success");setEditing(e=>!e);}}>{editing?"✓ Save":"✏️ Edit"}</Btn>
          </div>
        </div>
      </div>
    </Card>
    {[{label:"Contact",fields:[["name","Full Name"],["phone","Phone"],["city","City"],["email","Email"]]},{label:"Professional",fields:[["title","Job Title"],["bio","Bio"],["skills","Skills"],["langs","Languages"]]}].map(s=>(
      <Card key={s.label} style={{padding:"18px 22px"}}>
        <div style={{fontWeight:800,fontSize:13,color:th.text,marginBottom:12}}>{s.label}</div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(190px,1fr))",gap:10}}>
          {s.fields.map(([k,l])=>editing?<Input key={k} label={l} value={p[k]||""} onChange={set(k)}/>
          :<div key={k}><div style={{fontSize:11,fontWeight:700,color:th.textSec,marginBottom:2}}>{l}</div><div style={{fontSize:12,color:th.text}}>{p[k]||"—"}</div></div>)}
        </div>
      </Card>
    ))}
  </div>;
}

// ─── NOTIFICATION PANEL ───────────────────────────────────────────────────────
function NotifPanel({onClose}){
  const{th}=useApp();
  const[list,setList]=useState(NOTIFICATIONS);
  const icons={interview:"🎤",shortlist:"⭐",job:"💼"};
  return <div style={{position:"fixed",top:56,right:14,zIndex:2000,background:th.surface,borderRadius:14,boxShadow:th.shadowLg,border:`1px solid ${th.border}`,width:300,maxHeight:"65vh",overflow:"auto"}}>
    <div style={{padding:"12px 14px",borderBottom:`1px solid ${th.border}`,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
      <span style={{fontWeight:800,fontSize:13,color:th.text}}>Notifications</span>
      <div style={{display:"flex",gap:7}}>
        <button onClick={()=>setList(l=>l.map(n=>({...n,read:true})))} style={{background:"none",border:"none",color:T.green,fontSize:11,fontWeight:700,cursor:"pointer"}}>Mark all read</button>
        <button onClick={onClose} style={{background:"none",border:"none",color:th.textSec,cursor:"pointer",fontSize:15}}>✕</button>
      </div>
    </div>
    {list.map(n=><div key={n.id} style={{padding:"11px 14px",borderBottom:`1px solid ${th.border}`,display:"flex",gap:9,background:n.read?"none":T.greenLight+"40"}}>
      <span style={{fontSize:18}}>{icons[n.type]||"📣"}</span>
      <div style={{flex:1}}><div style={{fontSize:12,fontWeight:n.read?400:700,color:th.text,lineHeight:1.4}}>{n.message}</div><div style={{fontSize:10,color:th.textMuted,marginTop:2}}>{n.time}</div></div>
      {!n.read&&<div style={{width:7,height:7,borderRadius:"50%",background:T.green,flexShrink:0,marginTop:4}}/>}
    </div>)}
  </div>;
}

// ─── MAIN APP ─────────────────────────────────────────────────────────────────
const NAV_ITEMS=[
  {id:"dashboard",icon:"⊞",label:"Dashboard"},{id:"jobs",icon:"🔍",label:"Find Jobs"},
  {id:"applications",icon:"📋",label:"Applications"},{id:"ai",icon:"✦",label:"AI Tools"},
  {id:"saved",icon:"♡",label:"Saved Jobs"},{id:"pricing",icon:"💳",label:"Pricing"},
  {id:"payments",icon:"🧾",label:"Payments"},{id:"profile",icon:"◉",label:"Profile"},
];

export default function App(){
  const[dark,setDark]=useState(false);
  const[sideOpen,setSideOpen]=useState(true);
  const[nav,setNav]=useState("dashboard");
  const[user,setUser]=useState(null);
  const[showAuth,setShowAuth]=useState(null);
  const[showAI,setShowAI]=useState(false);
  const[aiTool,setAiTool]=useState(null);
  const[payPlan,setPayPlan]=useState(null);
  const[transactions,setTransactions]=useState([]);
  const[activePlan,setActivePlan]=useState(null);
  const[toasts,setToasts]=useState([]);
  const[savedList,setSavedList]=useState([]);
  const[applications,setApplications]=useState(SAMPLE_APPLICATIONS);
  const[showNotif,setShowNotif]=useState(false);
  const th=useMemo(()=>makeTheme(dark),[dark]);
  const savedJobs=useMemo(()=>new Set(savedList),[savedList]);
  const unread=NOTIFICATIONS.filter(n=>!n.read).length;

  // Subscription state derived from user
  const subState = useMemo(() => getSubscriptionState(user), [user]);

  const toast=useCallback((message,type="success")=>{const id=Date.now();setToasts(t=>[...t,{id,message,type}]);setTimeout(()=>setToasts(t=>t.filter(x=>x.id!==id)),4000);},[]);
  const requireAuth=useCallback(()=>{if(!user){setShowAuth("login");return false;}return true;},[user]);
  const toggleSave=useCallback(id=>{if(!requireAuth())return;setSavedList(p=>{const s=new Set(p);s.has(id)?s.delete(id):s.add(id);toast(s.has(id)?"Saved ♥":"Removed from saved",s.has(id)?"success":"info");return[...s];});},[requireAuth,toast]);
  const handleNav=useCallback(id=>{if(!user&&["applications","ai","payments","profile"].includes(id)){setShowAuth("login");return;}setNav(id);},[user]);
  const openAI=useCallback(toolId=>{if(!user){setShowAuth("login");return;}setAiTool(toolId||null);setShowAI(true);},[user]);

  const handleAuth = useCallback((u) => {
    setUser(u);
    setShowAuth(null);
  }, []);

  const handlePurchaseSuccess = useCallback((rec) => {
    setTransactions(t => [rec, ...t]);
    setActivePlan(rec.plan);
    setPayPlan(null);
    // Upgrade user's plan
    setUser(u => u ? { ...u, paidPlan: rec.planId } : u);
    setNav("payments");
  }, []);

  const ctx=useMemo(()=>({
    th,user,toast,requireAuth,toggleSave,savedJobs,applications,darkMode:dark,
    subState,setNav:handleNav,setShowAuth,
  }),[th,user,toast,requireAuth,toggleSave,savedJobs,applications,dark,subState,handleNav]);

  return <Ctx.Provider value={ctx}>
    <div style={{fontFamily:"'Inter','Segoe UI',system-ui,sans-serif",background:th.bg,minHeight:"100vh",display:"flex",flexDirection:"column",color:th.text,transition:"background .25s,color .25s",position:"relative"}}>
      {/* Trial banner */}
      <TrialBanner/>

      <div style={{display:"flex",flex:1}}>
        {/* Sidebar */}
        <div style={{width:sideOpen?214:56,background:T.navy,flexShrink:0,display:"flex",flexDirection:"column",transition:"width .25s ease",overflow:"hidden",position:"sticky",top:0,height:"100vh",zIndex:100}}>
          <div style={{padding:"16px 12px",borderBottom:"1px solid rgba(255,255,255,.07)",display:"flex",alignItems:"center",gap:9}}>
            <div style={{width:32,height:32,borderRadius:9,background:`linear-gradient(135deg,${T.green},${T.yellow})`,display:"flex",alignItems:"center",justifyContent:"center",fontWeight:900,color:T.navy,fontSize:12,flexShrink:0}}>EJ</div>
            {sideOpen&&<div><div style={{color:"#fff",fontWeight:900,fontSize:13,whiteSpace:"nowrap"}}>EthioJobs</div><div style={{color:T.green,fontSize:9,fontWeight:700,letterSpacing:.5}}>Connect</div></div>}
          </div>
          <nav style={{flex:1,padding:"9px 5px",display:"flex",flexDirection:"column",gap:1,overflowY:"auto"}}>
            {NAV_ITEMS.map(item=>{const active=nav===item.id;return(
              <button key={item.id} onClick={()=>handleNav(item.id)} style={{display:"flex",alignItems:"center",gap:9,padding:"9px 9px",borderRadius:8,background:active?`${T.green}20`:"none",border:active?`1px solid ${T.green}38`:"1px solid transparent",color:active?T.green:"rgba(255,255,255,.55)",cursor:"pointer",textAlign:"left",fontSize:12,fontWeight:active?700:400,transition:"all .15s",whiteSpace:"nowrap",overflow:"hidden",fontFamily:"inherit"}}>
                <span style={{fontSize:15,flexShrink:0}}>{item.icon}</span>
                {sideOpen&&item.label}
                {item.id==="pricing"&&sideOpen&&<span style={{marginLeft:"auto",background:T.yellow,color:T.navy,fontSize:8,fontWeight:900,borderRadius:3,padding:"1px 5px"}}>HOT</span>}
              </button>
            );})}
          </nav>
          {sideOpen&&subState?.isTrialActive&&(
            <div style={{margin:"0 8px",padding:"8px 10px",borderRadius:9,background:`${T.green}18`,border:`1px solid ${T.green}33`}}>
              <div style={{color:T.green,fontSize:10,fontWeight:800}}>🎉 Free Trial</div>
              <div style={{color:"rgba(255,255,255,.6)",fontSize:10,marginTop:1}}>{subState.daysLeft} days left</div>
              <div style={{height:3,borderRadius:2,background:"rgba(255,255,255,.1)",marginTop:5,overflow:"hidden"}}><div style={{height:"100%",background:T.green,width:`${(subState.daysLeft/14)*100}%`,borderRadius:2}}/></div>
            </div>
          )}
          <div style={{padding:"9px 7px",borderTop:"1px solid rgba(255,255,255,.07)"}}>
            {user?<div style={{display:"flex",alignItems:"center",gap:7,padding:"6px 5px"}}>
              <Avatar name={user.name} size={26} style={{flexShrink:0}}/>
              {sideOpen&&<div style={{flex:1,minWidth:0}}>
                <div style={{color:"#fff",fontSize:11,fontWeight:700,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{user.name}</div>
                <button onClick={()=>{setUser(null);toast("Signed out","info");}} style={{background:"none",border:"none",color:"rgba(255,255,255,.35)",fontSize:10,cursor:"pointer",padding:0}}>Sign out</button>
              </div>}
            </div>:<button onClick={()=>setShowAuth("login")} style={{display:"flex",alignItems:"center",gap:7,padding:"8px 9px",borderRadius:7,background:`${T.green}20`,border:`1px solid ${T.green}38`,color:T.green,cursor:"pointer",width:"100%",fontSize:12,fontWeight:700,fontFamily:"inherit"}}><span>🔑</span>{sideOpen&&"Sign in"}</button>}
          </div>
          <button onClick={()=>setSideOpen(s=>!s)} style={{margin:"0 6px 9px",display:"flex",alignItems:"center",gap:9,padding:"7px 9px",borderRadius:7,background:"none",border:`1px solid rgba(255,255,255,.08)`,color:"rgba(255,255,255,.35)",cursor:"pointer",fontSize:11,fontFamily:"inherit"}}><span style={{fontSize:13}}>{sideOpen?"◀":"▶"}</span>{sideOpen&&"Collapse"}</button>
        </div>

        {/* Main */}
        <div style={{flex:1,display:"flex",flexDirection:"column",minWidth:0,overflow:"hidden"}}>
          {/* Topbar */}
          <div style={{background:th.surface,borderBottom:`1px solid ${th.border}`,padding:"9px 18px",display:"flex",alignItems:"center",gap:10,position:"sticky",top:0,zIndex:200}}>
            <div style={{flex:1,maxWidth:400,position:"relative"}}>
              <span style={{position:"absolute",left:10,top:"50%",transform:"translateY(-50%)",fontSize:14,color:th.textMuted}}>🔍</span>
              <input placeholder="Search jobs, companies…" onChange={e=>handleNav("jobs")} style={{width:"100%",padding:"7px 10px 7px 32px",borderRadius:9,border:`1.5px solid ${th.border}`,background:th.bg,color:th.text,fontSize:12,outline:"none",boxSizing:"border-box",fontFamily:"inherit"}}/>
            </div>
            <div style={{display:"flex",alignItems:"center",gap:7,marginLeft:"auto"}}>
              {subState?.isTrialActive&&<Chip color={T.green}>🎉 {subState.daysLeft}d trial</Chip>}
              {subState?.isPaid&&<Chip color={T.green}>✓ {activePlan}</Chip>}
              <button onClick={()=>setDark(d=>!d)} style={{background:th.surfaceAlt,border:`1px solid ${th.border}`,borderRadius:7,padding:"6px 9px",cursor:"pointer",fontSize:14}}>{dark?"☀️":"🌙"}</button>
              <div style={{position:"relative"}}>
                <button onClick={()=>setShowNotif(s=>!s)} style={{background:th.surfaceAlt,border:`1px solid ${th.border}`,borderRadius:7,padding:"6px 9px",cursor:"pointer",fontSize:14,position:"relative"}}>
                  🔔{unread>0&&<span style={{position:"absolute",top:3,right:3,width:7,height:7,borderRadius:"50%",background:T.red,border:`2px solid ${th.surface}`}}/>}
                </button>
                {showNotif&&<NotifPanel onClose={()=>setShowNotif(false)}/>}
              </div>
              {user?<Avatar name={user.name} size={32} style={{cursor:"pointer"}} onClick={()=>handleNav("profile")}/>
              :<Btn onClick={()=>setShowAuth("register")} variant="primary" size="sm">Start Free Trial</Btn>}
            </div>
          </div>

          {/* Page content */}
          <main style={{flex:1,padding:"22px 20px",overflowY:"auto",maxWidth:1260,width:"100%",margin:"0 auto",boxSizing:"border-box"}}>
            {nav==="dashboard"   &&<Dashboard onNav={handleNav}/>}
            {nav==="jobs"        &&<JobsPage/>}
            {nav==="applications"&&<ApplicationsPage/>}
            {nav==="ai"          &&<AIToolsPage onChat={openAI}/>}
            {nav==="saved"       &&<SavedPage/>}
            {nav==="pricing"     &&<PricingPage onPurchase={p=>{if(!requireAuth())return;setPayPlan(p);}}/>}
            {nav==="payments"    &&<PaymentsPage transactions={transactions} activePlan={activePlan} onGoToPricing={()=>setNav("pricing")}/>}
            {nav==="profile"     &&<ProfilePage user={user}/>}
          </main>
        </div>
      </div>

      {/* Floating AI btn */}
      <button onClick={()=>openAI()} style={{position:"fixed",bottom:24,right:24,zIndex:500,background:`linear-gradient(135deg,${T.green},${T.greenDark})`,color:"#fff",border:"none",borderRadius:"50%",width:52,height:52,fontSize:20,cursor:"pointer",boxShadow:`0 6px 22px ${T.green}55`,display:"flex",alignItems:"center",justifyContent:"center"}}>✦</button>

      {/* Modals */}
      {showAuth &&<AuthModal mode={showAuth} onClose={()=>setShowAuth(null)} onAuth={handleAuth}/>}
      {showAI   &&<AIChat onClose={()=>{setShowAI(false);setAiTool(null);}} toolId={aiTool}/>}
      {payPlan  &&<PaymentModal plan={payPlan} onClose={()=>setPayPlan(null)} onSuccess={handlePurchaseSuccess}/>}

      {/* Toasts */}
      <div style={{position:"fixed",bottom:24,left:"50%",transform:"translateX(-50%)",zIndex:9999,display:"flex",flexDirection:"column",gap:7,alignItems:"center"}}>
        {toasts.map(t=><Toast key={t.id} message={t.message} type={t.type} onClose={()=>setToasts(ts=>ts.filter(x=>x.id!==t.id))}/>)}
      </div>
    </div>
    <style>{`
      *,*::before,*::after{box-sizing:border-box}
      body{margin:0;-webkit-font-smoothing:antialiased}
      input,textarea,select,button{font-family:inherit}
      ::-webkit-scrollbar{width:5px;height:5px}
      ::-webkit-scrollbar-thumb{background:rgba(100,120,150,.3);border-radius:4px}
      @keyframes spin{to{transform:rotate(360deg)}}
      @keyframes bounce{0%,80%,100%{transform:translateY(0)}40%{transform:translateY(-5px)}}
      @keyframes slideIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
      button:focus-visible,input:focus-visible{outline:2px solid #078930;outline-offset:2px}
      @media(prefers-reduced-motion:reduce){*{animation-duration:.01ms!important;transition-duration:.01ms!important}}
    `}</style>
  </Ctx.Provider>;
}
