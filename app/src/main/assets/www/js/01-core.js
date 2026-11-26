let keyboardBaselineHeight=(window.visualViewport&&window.visualViewport.height)||window.innerHeight||document.documentElement.clientHeight||0;
let layoutBaselineHeight=window.innerHeight||document.documentElement.clientHeight||keyboardBaselineHeight;
let nativeKeyboardOpen=false;
let fallbackKeyboardOpen=false;
let nativeKeyboardInsetCss=0;
let fallbackKeyboardInsetCss=0;
window.__keyboardOpen=false;

function syncKeyboardAvoidance(){
  const currentLayout=Math.round(window.innerHeight||document.documentElement.clientHeight||layoutBaselineHeight||0);
  if(!nativeKeyboardOpen&&!fallbackKeyboardOpen&&currentLayout>0){
    layoutBaselineHeight=Math.max(layoutBaselineHeight,currentLayout);
  }
  const layoutShrink=Math.max(0,Math.round(layoutBaselineHeight-currentLayout));
  const reported=nativeKeyboardOpen?nativeKeyboardInsetCss:fallbackKeyboardInsetCss;
  // Android 15 may leave WebView full-height and place the IME over it. If
  // adjustResize already consumed part/all of the IME, subtract that layout
  // shrink so we never add the keyboard height twice.
  const avoidance=Math.max(0,Math.round(reported-layoutShrink));
  document.documentElement.style.setProperty('--keyboardInset',avoidance+'px');
  if(document.body)document.body.classList.toggle('keyboard-open',nativeKeyboardOpen||fallbackKeyboardOpen);
}

function applyKeyboardState(){
  const next=nativeKeyboardOpen||fallbackKeyboardOpen;
  syncKeyboardAvoidance();
  if(next===window.__keyboardOpen)return;
  window.__keyboardOpen=next;
  window.dispatchEvent(new CustomEvent('dzenKeyboardState',{detail:{open:next}}));
}

function updateFallbackKeyboardState(){
  const vv=window.visualViewport;
  const current=Math.round((vv&&vv.height)||window.innerHeight||document.documentElement.clientHeight||0);
  if(!window.__keyboardOpen&&current>keyboardBaselineHeight)keyboardBaselineHeight=current;
  const delta=Math.max(0,Math.round(keyboardBaselineHeight-current));
  fallbackKeyboardInsetCss=delta;
  fallbackKeyboardOpen=delta>=100;
  applyKeyboardState();
}

window.onNativeKeyboardInset=function(inset,open){
  nativeKeyboardOpen=!!open;
  const scale=Math.max(1,Number(window.devicePixelRatio)||1);
  nativeKeyboardInsetCss=nativeKeyboardOpen?Math.max(0,Math.round((Number(inset)||0)/scale)):0;
  if(!nativeKeyboardOpen)fallbackKeyboardOpen=false;
  applyKeyboardState();
  if(!nativeKeyboardOpen)setTimeout(updateFallbackKeyboardState,40);
};

if(window.visualViewport){
  window.visualViewport.addEventListener('resize',updateFallbackKeyboardState);
  window.visualViewport.addEventListener('scroll',syncKeyboardAvoidance);
}
window.addEventListener('resize',updateFallbackKeyboardState);
window.addEventListener('orientationchange',function(){
  setTimeout(function(){
    const current=(window.visualViewport&&window.visualViewport.height)||window.innerHeight||document.documentElement.clientHeight||0;
    const currentLayout=window.innerHeight||document.documentElement.clientHeight||0;
    if(!window.__keyboardOpen){
      keyboardBaselineHeight=current;
      if(currentLayout)layoutBaselineHeight=currentLayout;
    }
    updateFallbackKeyboardState();
  },350);
});
setTimeout(updateFallbackKeyboardState,0);

let sheetFocusRevealTimer=null;
function keepFocusedSheetFieldVisible(){
  clearTimeout(sheetFocusRevealTimer);
  sheetFocusRevealTimer=setTimeout(function(){
    const active=document.activeElement;
    if(!active||active===document.body||active===editor)return;
    const sheet=active.closest&&active.closest('.sheet');
    if(!sheet||!sheet.parentElement||!sheet.parentElement.classList.contains('open'))return;
    try{active.scrollIntoView({block:'center',inline:'nearest',behavior:'smooth'})}catch(e){
      try{active.scrollIntoView(false)}catch(_e){}
    }
  },90);
}
document.addEventListener('focusin',function(event){
  if(event.target&&event.target.closest&&event.target.closest('.sheet'))keepFocusedSheetFieldVisible();
});
window.addEventListener('dzenKeyboardState',function(event){
  if(event.detail&&event.detail.open)keepFocusedSheetFieldVisible();
});

const editor=document.getElementById('editor'), preview=document.getElementById('preview'), htmlCode=document.getElementById('htmlCode');
const exampleRiskWords='VPN\nВПН\nобход\nобход блокировок\nразблокировка\nпрокси\nанонимайзер';
const defaultSettings={font:'serif',size:19,line:1.7,theme:'system',paper:'gray',accent:'#D65C43',backgroundVeil:0.6,backgroundText:'dark',customBackgroundId:'',wpm:200,tts:1.0,autosave:true,showCode:false,headingCheck:true,headingMin:8,headingMax:80,sentenceCheck:true,sentenceMax:30,paragraphCheck:true,paragraphMax:650,frequentCheck:true,frequentMin:8,nearbyCheck:true,structureCheck:true,structureMax:1800,phraseCheck:true,openingCheck:true,headingStructureCheck:true,markdownCheck:true,aiStyleCheck:true,proofCheck:true,dzenCheck:true,spellCheck:true,spellYoMode:'normal',riskCheck:true,riskWords:exampleRiskWords};
let settings={...defaultSettings}; let speaking=false; let saveTimer=null; let currentAnalysis={issues:[],warningCount:0,metrics:{}};
let inputWasPaste=false;
const USER_SYNONYMS_KEY='dzenUserSynonymsV1';
let userSynonyms={};
// Единственный источник правил — rules/dzen-rules.json. Ресурс
// js/00-dzen-rules.js генерируется tools/check_dzen_rules.py и валидируется
// сборкой; второй редактируемой базы в коде больше нет.
const DZEN_RULES_PACK=(typeof window!=='undefined'&&window.DZEN_RULES_PACK&&validDzenRules(window.DZEN_RULES_PACK))?window.DZEN_RULES_PACK:null;
let dzenRules=DZEN_RULES_PACK;
function dzenRulesAvailable(){return !!(dzenRules&&validDzenRules(dzenRules))}
function dzenRulesVersion(){return dzenRulesAvailable()?String(dzenRules.version||'без версии'):''}
function dzenRulesDigest(){try{return String((window.DZEN_RULES_PACK_META&&window.DZEN_RULES_PACK_META.sourceSha256)||'').slice(0,16)}catch(e){return ''}}
function validDzenRules(o){if(!o||typeof o!=='object')return false;if(Number(o.schema)!==2)return false;if(!String(o.version||'').trim())return false;if(!Array.isArray(o.manual_checks))return false;if(!Array.isArray(o.categories)||o.categories.length<1)return false;return o.categories.every(c=>c&&String(c.id||'').trim()&&String(c.title||'').trim())}
function activeDzenRules(){return dzenRulesAvailable()?dzenRules:null}
function loadDzenRules(){dzenRules=DZEN_RULES_PACK;return dzenRules}
function updateDzenRulesStatus(){const el=document.getElementById('dzenRulesStatus');if(!el)return;if(!dzenRulesAvailable()){el.innerHTML='<b>Правила Дзена не проверены</b><br>Пакет правил недоступен в этой сборке.';return}const r=dzenRules,digest=dzenRulesDigest();el.innerHTML=`Локальная база: <b>${escapeHtml(String(r.version||'без версии'))}</b><br>Категорий: <b>${r.categories.length}</b>${digest?' · sha256 '+escapeHtml(digest):''}<br>Статья проверяется только на устройстве.`}
