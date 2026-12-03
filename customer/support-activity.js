const account = document.querySelector(".account-nav");
const bell = document.getElementById("workspaceNotifications");
const target = account?.querySelector('a[href="#supportSection"]') || bell;
const preferenceKey = "rpm-support-audio:" + (account ? "account" : "workspace");
let audio, previous, enabled = false, volume = .25, busy = false;
try {
  const settings = JSON.parse(localStorage.getItem(preferenceKey) || "{}");
  enabled = settings.enabled === true;
  if (Number.isFinite(settings.volume)) volume = Math.min(1,Math.max(0,settings.volume));
} catch {}
function tone() {
  if (!audio || audio.state !== "running" || !volume) return;
  const oscillator=audio.createOscillator(), gain=audio.createGain(), now=audio.currentTime;
  oscillator.frequency.setValueAtTime(660,now);
  oscillator.frequency.setValueAtTime(880,now+.09);
  gain.gain.setValueAtTime(volume*.14,now);
  gain.gain.exponentialRampToValueAtTime(.001,now+.23);
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start(now);
  oscillator.stop(now+.24);
}
async function unlock() {
  if (!enabled) return;
  if (!audio) audio = new AudioContext();
  await audio.resume();
}
if (target) {
  const settings = document.createElement("details");
  const heading = document.createElement("summary");
  heading.textContent = "Звук поддержки";
  const toggle = document.createElement("input"), slider = document.createElement("input"), test = document.createElement("button");
  const toggleLabel = document.createElement("label"), volumeLabel = document.createElement("label");
  toggle.type="checkbox";
  toggle.checked=enabled;
  slider.type="range";
  slider.min="0"; slider.max="1"; slider.step=".05"; slider.value=volume;
  toggleLabel.append(toggle," Включить звук");
  volumeLabel.append("Громкость",slider);
  test.type="button"; test.textContent="Проверить звук";
  const store = () => { try { localStorage.setItem(preferenceKey,JSON.stringify({enabled,volume})); } catch {} };
  toggle.addEventListener("change",()=>{enabled=toggle.checked;store();if(enabled)void unlock().catch(()=>{});});
  slider.addEventListener("input",()=>{volume=Number(slider.value);store();});
  test.addEventListener("click",async()=>{enabled=toggle.checked=true;store();try{await unlock();tone();}catch{}});
  settings.append(heading,toggleLabel,volumeLabel,test);
  (document.getElementById("supportSection") || document.getElementById("support"))?.append(settings);
  window.addEventListener("pointerdown",()=>{ if (enabled && audio?.state !== "running") void unlock().catch(()=>{}); });
  const badge=document.createElement("small");
  badge.hidden=true;
  const destination=document.querySelector('#mainNavigation [data-tab="support"]') || target;
  destination.append(badge);
  async function poll() {
    if (busy || document.hidden) return;
    busy=true;
    try {
      const prefix=!account && document.querySelector('#mainNavigation [data-tab="support"]:not([hidden])') ? "admin" : "customer";
      const response=await fetch("/api/"+prefix+"/support/activity",{cache:"no-store",signal:AbortSignal.timeout(8000)});
      if(!response.ok) return;
      const activity=await response.json();
      badge.textContent=activity.unread?" "+activity.unread:"";
      badge.hidden=!activity.unread;
      if (previous!==undefined && activity.latest && activity.latest!==previous && enabled) tone();
      previous=activity.latest;
    } catch {}
    finally { busy=false; }
  }
  setInterval(poll,15000);
  document.addEventListener("visibilitychange",poll);
  void poll();
}
