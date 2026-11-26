// Статьи: загрузка, переключение, автосохранение и статусы.
//
// Мост отдаёт JSON-контракт (ok / not_found / read_error, save → ok /
// conflict / missing / write_error). Ошибка чтения больше не выглядит как
// пустой документ: редактор блокируется, оригинал не перезаписывается, а
// каждая запись привязана к снимку (documentId, revision, text).

let activeArticleId='';
let activeArticleRevision='';
let articleSaveTimer=null;
let articleSaveInterval=null;
let articleDirty=false;
let articleSaveState='saved';       // saved | dirty | saving | error
let articleStorageState='none';     // ok | not_found | read_error | none
let articleStorageBlocked=false;
let articleSaveErrorText='';

function documentsAvailable(){
  return !!(window.AndroidDocuments&&typeof AndroidDocuments.activeArticleState==='function'&&typeof AndroidDocuments.saveArticle==='function');
}

function bridgeJson(raw,fallback){
  try{
    const value=JSON.parse(String(raw==null?'':raw));
    return value&&typeof value==='object'?value:(fallback||{});
  }catch(e){
    return fallback||{};
  }
}

function bytesLabel(value){
  const n=Math.max(0,Number(value)||0);
  if(n<1024)return Math.round(n)+' Б';
  if(n<1024*1024)return (n/1024).toFixed(n<10*1024?1:0)+' КБ';
  return (n/(1024*1024)).toFixed(n<10*1024*1024?1:0)+' МБ';
}

function pluralWords(n){
  const value=Math.abs(Number(n)||0)%100,last=value%10;
  if(value>10&&value<20)return 'слов';
  if(last===1)return 'слово';
  if(last>=2&&last<=4)return 'слова';
  return 'слов';
}

function articleWordCount(text){
  return fastWordCount(String(text==null?'':text));
}

function articleTitleFromText(text){
  const lines=String(text||'').split(/\r?\n/);
  for(const raw of lines){
    let line=raw.trim();
    if(!line)continue;
    line=line.replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s*/,'')
      .replace(/\[([^\]]+)\]\([^)]*\)/g,'$1')
      .replace(/[*_~\x60#]/g,'')
      .replace(/\s+/g,' ')
      .trim();
    if(line)return line.length>72?line.slice(0,72)+'…':line;
  }
  return 'Новая статья';
}

function articleFileName(){
  let name=articleTitleFromText(editor.value).replace(/[\\/:*?"<>|]+/g,' ').replace(/\s+/g,' ').trim();
  if(!name||name==='Новая статья'||name==='Без названия')name='Статья';
  if(name.length>72)name=name.slice(0,72).trim();
  return name+'.md';
}

function articleStatusText(){
  if(articleStorageBlocked)return 'Не сохранено';
  if(articleSaveState==='error')return 'Не сохранено';
  if(articleSaveState==='saving')return 'Сохраняю…';
  if(articleSaveState==='dirty')return 'Есть изменения';
  return 'Сохранено';
}

function setArticleSaveState(state,message){
  articleSaveState=state;
  if(state==='error')articleSaveErrorText=message||'';
  updateCurrentArticleUi();
}

function updateCurrentArticleUi(){
  const text=editor.value||'';
  const title=articleTitleFromText(text);
  const words=articleWordCount(text);

  const titleEl=document.getElementById('drawerCurrentTitle');
  if(titleEl)titleEl.textContent=title;
  const meta=document.getElementById('drawerCurrentMeta');
  if(meta)meta.textContent=words+' '+pluralWords(words)+' · '+articleStatusText();

  const chip=document.getElementById('saveStatus');
  if(chip){
    chip.textContent=articleStatusText();
    chip.classList.toggle('saveError',articleSaveState==='error'||articleStorageBlocked);
    chip.classList.toggle('saveDirty',articleSaveState==='dirty');
    chip.disabled=!(articleSaveState==='error'||articleStorageBlocked);
    chip.setAttribute('aria-label','Статус сохранения: '+articleStatusText());
  }

  const fallback=document.getElementById('saveFallback');
  if(fallback)fallback.hidden=articleSaveState!=='error';

  const analysisEl=document.getElementById('analysisStateText');
  if(analysisEl&&typeof analysisStateLabel==='function')analysisEl.textContent='Проверка: '+analysisStateLabel();

  const view=document.getElementById('drawerViewToggle');
  const previewPane=document.getElementById('previewPane');
  if(view)view.textContent=previewPane&&previewPane.classList.contains('active')?'Вернуться в редактор':'Предпросмотр';
}

// --------------------------------------------------------- состояние ошибки ---

function versionCountFor(id){
  if(!id||!documentsAvailable())return 0;
  try{
    const payload=bridgeJson(AndroidDocuments.listVersions(id),{versions:[]});
    return Array.isArray(payload.versions)?payload.versions.length:0;
  }catch(e){return 0}
}

function showArticleStorageError(kind,detail){
  articleStorageBlocked=true;
  articleStorageState=kind==='not_found'?'not_found':'read_error';
  const box=document.getElementById('storageError');
  if(box){
    const title=document.getElementById('storageErrorTitle');
    if(title)title.textContent=kind==='not_found'?'Статья не найдена':'Не удалось прочитать статью';
    const text=document.getElementById('storageErrorText');
    if(text)text.textContent=detail||'Текст не изменён. Приложение не будет сохранять поверх нечитаемого файла.';
    const version=document.getElementById('storageErrorVersion');
    if(version)version.hidden=versionCountFor(activeArticleId)===0;
    box.classList.add('open');
  }
  editor.readOnly=true;
  editor.setAttribute('aria-readonly','true');
  updateCurrentArticleUi();
}

function hideArticleStorageError(){
  articleStorageBlocked=false;
  articleStorageState='ok';
  const box=document.getElementById('storageError');
  if(box)box.classList.remove('open');
  editor.readOnly=false;
  editor.removeAttribute('aria-readonly');
}

function retryArticleLoad(){
  if(!documentsAvailable())return false;
  const id=activeArticleId;
  if(!id)return initArticleWorkspace();
  const result=bridgeJson(AndroidDocuments.loadArticle(id),{status:'read_error'});
  if(result.status!=='ok'){
    showArticleStorageError(result.status==='not_found'?'not_found':'read_error','Повторное чтение снова не удалось. Оригинал не изменён.');
    return false;
  }
  hideArticleStorageError();
  activeArticleRevision=String(result.revision||'');
  editor.value=String(result.text||'');
  resetArticleAutosaveState();
  articleSaveState='saved';
  updateCurrentArticleUi();
  render(false);
  toast('Статья прочитана');
  return true;
}

function openVersionAsCopy(){
  const id=activeArticleId;
  if(!id||!documentsAvailable())return;
  let versions=[];
  try{versions=bridgeJson(AndroidDocuments.listVersions(id),{versions:[]}).versions||[]}catch(e){versions=[]}
  if(!versions.length){toast('У этой статьи нет сохранённых версий');return}
  const text=String(AndroidDocuments.loadVersion(id,String(versions[0].id))||'');
  if(!text){toast('Не удалось прочитать версию');return}
  const created=bridgeJson(AndroidDocuments.createArticle(),{});
  if(created.status!=='ok'||!created.documentId){toast('Не удалось создать копию');return}
  const saved=bridgeJson(AndroidDocuments.saveArticle(created.documentId,String(created.revision||''),text),{});
  if(saved.status!=='ok'){toast('Не удалось сохранить копию версии');return}
  activeArticleId=created.documentId;
  activeArticleRevision=String(saved.revision||'');
  hideArticleStorageError();
  editor.value=text;
  resetArticleAutosaveState();
  articleSaveState='saved';
  markAnalysisStale();
  render(false);
  updateCurrentArticleUi();
  renderSavedArticles();
  toast('Версия открыта как новая статья. Оригинал не изменён');
}

// ------------------------------------------------------------- запуск -------

function initArticleWorkspace(){
  if(!documentsAvailable()){
    const draft=settings.autosave?localStorage.getItem('dzenDraft'):'';
    if(draft)editor.value=draft;
    return false;
  }

  const state=bridgeJson(AndroidDocuments.activeArticleState(),{status:'error'});
  if(state.status==='none'){
    const created=bridgeJson(AndroidDocuments.createArticle(),{});
    if(created.status!=='ok'||!created.documentId){
      showArticleStorageError('read_error','Не удалось создать новую статью в хранилище.');
      return true;
    }
    return activateLoadedArticle(created.documentId,String(created.revision||''),'',true);
  }
  if(state.status==='ok'&&state.documentId){
    return loadArticleIntoEditor(String(state.documentId),true);
  }
  activeArticleId=String(state.documentId||'');
  showArticleStorageError(state.status==='not_found'?'not_found':'read_error',
    state.status==='not_found'
      ?'Файл статьи отсутствует на устройстве. Новый файл с тем же ID не создаётся.'
      :'Хранилище вернуло ошибку чтения. Текст не изменён и не будет перезаписан.');
  return true;
}

function loadArticleIntoEditor(id,firstRun){
  const result=bridgeJson(AndroidDocuments.loadArticle(id),{status:'read_error'});
  if(result.status!=='ok'){
    activeArticleId=id;
    activeArticleRevision='';
    showArticleStorageError(result.status==='not_found'?'not_found':'read_error',
      result.status==='not_found'
        ?'Файл статьи не найден. Оригинал не перезаписан.'
        :'Не удалось прочитать файл статьи. Оригинал не перезаписан.');
    return false;
  }
  return activateLoadedArticle(id,String(result.revision||''),String(result.text||''),firstRun);
}

function activateLoadedArticle(id,revision,text,firstRun){
  activeArticleId=id;
  activeArticleRevision=revision;
  articleStorageState='ok';
  hideArticleStorageError();
  editor.value=text;
  resetArticleAutosaveState();
  articleSaveState='saved';
  if(firstRun)migrateLegacyDraft();
  updateCurrentArticleUi();
  return true;
}

function migrateLegacyDraft(){
  let legacy='';
  try{legacy=localStorage.getItem('dzenDraft')||''}catch(e){}
  if(!legacy||editor.value)return;
  const snapshot={id:activeArticleId,revision:activeArticleRevision,text:legacy};
  const result=bridgeJson(AndroidDocuments.saveArticle(snapshot.id,snapshot.revision,snapshot.text),{status:'write_error'});
  if(result.status==='ok'){
    activeArticleRevision=String(result.revision||'');
    editor.value=legacy;
    try{localStorage.removeItem('dzenDraft')}catch(e){}
    articleDirty=false;
    return;
  }
  // Не удаляем единственную старую копию, пока нативное хранилище не
  // подтвердило запись. Фоновое автосохранение попробует ещё раз.
  editor.value=legacy;
  articleDirty=true;
  scheduleArticleSave();
  toast('Черновик восстановлен. Сохранение будет повторено автоматически');
}

// ------------------------------------------------------------ сохранение ----

function persistCurrentArticleNow(){
  clearTimeout(articleSaveTimer);
  articleSaveTimer=null;
  if(!documentsAvailable()||!activeArticleId)return false;
  if(articleStorageBlocked)return false;

  const snapshot={id:activeArticleId,revision:activeArticleRevision,text:editor.value||''};
  setArticleSaveState('saving');
  let result;
  try{
    result=bridgeJson(AndroidDocuments.saveArticle(snapshot.id,snapshot.revision,snapshot.text),{status:'write_error',code:'bridge'});
  }catch(e){
    result={status:'write_error',code:'exception'};
  }

  if(result.status==='ok'){
    activeArticleRevision=String(result.revision||activeArticleRevision);
    if((editor.value||'')===snapshot.text&&activeArticleId===snapshot.id){
      articleDirty=false;
      setArticleSaveState('saved');
    }else{
      // Пока шла запись, автор напечатал ещё: снимок подтверждён, но редакция
      // остаётся изменённой.
      articleDirty=true;
      setArticleSaveState('dirty');
    }
    return true;
  }

  articleDirty=true;
  const message=result.status==='conflict'
    ?'Файл статьи изменён извне. Текст остался в редакторе и не записан поверх.'
    :'Не удалось записать статью на устройство.';
  setArticleSaveState('error',message);
  return false;
}

function retryArticleAction(){
  if(articleStorageBlocked)retryArticleLoad();
  else retryArticleSave();
}

function retryArticleSave(){
  if(articleStorageBlocked){retryArticleLoad();return}
  if(persistCurrentArticleNow())toast('Сохранено');
  else toast(articleSaveErrorText||'Не удалось сохранить статью');
}

function flushArticleAutosave(){
  if(!articleDirty||articleStorageBlocked)return;
  if(persistCurrentArticleNow()){
    updateCurrentArticleUi();
    const side=document.getElementById('sideBackdrop');
    if(side&&side.classList.contains('open'))renderSavedArticles();
  }
}

function scheduleArticleSave(){
  if(!documentsAvailable()||!activeArticleId||articleStorageBlocked)return;
  articleDirty=true;
  setArticleSaveState('dirty');
  clearTimeout(articleSaveTimer);
  articleSaveTimer=setTimeout(flushArticleAutosave,900);
  if(!articleSaveInterval){
    articleSaveInterval=setInterval(flushArticleAutosave,5000);
  }
}

function resetArticleAutosaveState(){
  clearTimeout(articleSaveTimer);
  articleSaveTimer=null;
  articleDirty=false;
}

function preserveCurrentArticleBeforeSwitch(reason){
  const text=editor.value||'';
  const versionReason=reason||'Перед сменой статьи';

  if(documentsAvailable()){
    if(!activeArticleId){
      toast('Не удалось определить текущую статью. Переход отменён');
      return false;
    }
    if(articleStorageBlocked){
      toast('Текущая статья не прочитана. Переход отменён');
      return false;
    }

    // Если пользователь только что удалил весь текст, на диске ещё может
    // оставаться предыдущая непустая редакция. Сохраняем её в историю до
    // записи пустого состояния, иначе быстрый переход на другую статью
    // может сделать это состояние невосстановимым.
    if(!text.trim()&&articleDirty&&typeof AndroidDocuments.saveVersion==='function'){
      try{
        const current=bridgeJson(AndroidDocuments.loadArticle(activeArticleId),{status:'read_error'});
        if(current.status==='ok'&&String(current.text||'').trim()){
          const result=JSON.parse(AndroidDocuments.saveVersion(activeArticleId,versionReason,String(current.text))||'{}');
          if(!(result.ok||result.duplicate)){
            toast('Не удалось сохранить защитную версию. Переход отменён');
            return false;
          }
        }
      }catch(e){
        toast('Не удалось сохранить защитную версию. Переход отменён');
        return false;
      }
    }

    if(!persistCurrentArticleNow()){
      toast('Не удалось сохранить текущую статью. Переход отменён');
      return false;
    }
  }else{
    try{
      if(text)localStorage.setItem('dzenDraft',text);
      else localStorage.removeItem('dzenDraft');
    }catch(e){
      toast('Не удалось сохранить текущую статью. Переход отменён');
      return false;
    }
  }

  if(text.trim()&&typeof saveVersionSnapshot==='function'){
    saveVersionSnapshot(versionReason,true);
  }
  return true;
}

// ------------------------------------------------------------ переключение ---

function resetEditorPanels(){
  try{if(typeof stopSpeak==='function'&&speaking)stopSpeak()}catch(e){}
  try{closeReplacement()}catch(e){}
  try{closeNearbyRepeat()}catch(e){}
  try{closeRepeatNavigator()}catch(e){}
  try{closeIssueNavigator()}catch(e){}
  if(typeof resetUndoHistory==='function')resetUndoHistory();
}

function setEditorTextForArticle(text,focus){
  resetArticleAutosaveState();
  editor.value=String(text||'');
  resetEditorPanels();
  markAnalysisStale();
  render(false);
  showPane('edit');
  if(focus){
    setTimeout(function(){
      editor.focus();
      const pos=editor.value.length;
      editor.setSelectionRange(pos,pos);
    },80);
  }
}

function createNewArticle(){
  if(!preserveCurrentArticleBeforeSwitch('Перед новой статьёй'))return;

  if(documentsAvailable()){
    const created=bridgeJson(AndroidDocuments.createArticle(),{});
    if(created.status!=='ok'||!created.documentId){
      toast('Не удалось создать новую статью');
      return;
    }
    activeArticleId=created.documentId;
    activeArticleRevision=String(created.revision||'');
    hideArticleStorageError();
  }else{
    activeArticleId='local_'+Date.now();
  }

  setEditorTextForArticle('',true);
  articleSaveState='saved';
  try{localStorage.removeItem('dzenDraft')}catch(e){}
  closeSideDrawer();
  updateCurrentArticleUi();
  renderSavedArticles();
}

function openSavedArticle(id){
  if(!documentsAvailable())return;
  const next=String(id||'');
  if(!next||next===activeArticleId){closeSideDrawer();return}
  if(articleStorageBlocked){toast('Сначала восстановите текущую статью');return}
  if(!preserveCurrentArticleBeforeSwitch('Перед сменой статьи'))return;

  // Сначала читаем цель и только после этого меняем активный ID. Ошибка
  // чтения оставляет предыдущую статью открытой и нетронутой.
  const result=bridgeJson(AndroidDocuments.loadArticle(next),{status:'read_error'});
  if(result.status!=='ok'){
    toast(result.status==='not_found'?'Статья не найдена':'Не удалось прочитать статью. Текущая статья не изменена');
    return;
  }
  const activated=bridgeJson(AndroidDocuments.setActiveArticle(next),{});
  if(activated.status!=='ok'){
    toast('Не удалось открыть статью');
    return;
  }
  setEditorTextForArticle(String(result.text||''),false);
  activeArticleId=next;
  activeArticleRevision=String(result.revision||'');
  articleStorageState='ok';
  hideArticleStorageError();
  articleSaveState='saved';
  closeSideDrawer();
  updateCurrentArticleUi();
}

async function deleteSavedArticle(id){
  if(!documentsAvailable())return;
  const articles=loadSavedArticles();
  const item=articles.find(function(x){return x.id===id});
  const title=item&&item.title?item.title:'эту статью';
  const ok=await appConfirm('Удалить статью?','«'+title+'» и её версии будут удалены с устройства.','Удалить',true);
  if(!ok)return;
  const wasActive=id===activeArticleId;
  if(!AndroidDocuments.deleteArticle(id)){toast('Не удалось удалить статью');return}
  if(wasActive){
    const created=bridgeJson(AndroidDocuments.createArticle(),{});
    if(created.status!=='ok'||!created.documentId){
      activeArticleId='';
      setEditorTextForArticle('',false);
      toast('Статья удалена, но не удалось создать новое рабочее окно');
      renderSavedArticles();
      updateCurrentArticleUi();
      return;
    }
    activeArticleId=created.documentId;
    activeArticleRevision=String(created.revision||'');
    hideArticleStorageError();
    setEditorTextForArticle('',true);
    articleSaveState='saved';
  }
  renderSavedArticles();
  updateCurrentArticleUi();
  toast('Статья удалена');
}

function loadSavedArticles(){
  if(!documentsAvailable())return [];
  try{
    const items=JSON.parse(AndroidDocuments.listArticles()||'[]');
    return Array.isArray(items)?items:[];
  }catch(e){
    return [];
  }
}

function renderSavedArticles(){
  const root=document.getElementById('savedArticlesList');
  const count=document.getElementById('savedArticlesCount');
  if(!root)return;
  const items=loadSavedArticles();
  if(count)count.textContent=String(items.length);
  if(!items.length){
    root.innerHTML='<div class="drawerEmpty">Сохранённых статей пока нет</div>';
    return;
  }
  root.innerHTML=items.map(function(item){
    const id=String(item.id||'').replace(/'/g,'');
    const active=id===activeArticleId;
    const title=escapeHtml(item.title||'Без названия');
    const date=new Date(Number(item.updated)||Date.now()).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
    return '<div class="savedArticleRow '+(active?'active':'')+'">'+
      '<button type="button" class="savedArticleOpen" onclick="openSavedArticle(\''+id+'\')">'+
        '<span class="savedArticleTitle">'+title+'</span>'+
        '<span class="savedArticleMeta">'+date+' · '+bytesLabel(item.size)+'</span>'+
      '</button>'+
      '<button type="button" class="savedArticleDelete" onclick="deleteSavedArticle(\''+id+'\')" aria-label="Удалить статью">×</button>'+
    '</div>';
  }).join('');
}

function toggleEditorPreview(){
  const previewPane=document.getElementById('previewPane');
  const previewActive=previewPane&&previewPane.classList.contains('active');
  showPane(previewActive?'edit':'preview');
  updateCurrentArticleUi();
  closeSideDrawer();
}

function drawerCopyForPublication(){
  closeSideDrawer();
  copyRichHtml();
}

function drawerSpeak(){
  closeSideDrawer();
  toggleSpeak();
}

function updateDrawerSpeakLabel(){
  const button=document.getElementById('drawerSpeakBtn');
  if(button)button.textContent=speaking?'Остановить озвучку':'Озвучить';
}

function saveCurrentArticleToFile(){
  if(!editor.value.trim()){toast('Текущая статья пустая');return}
  persistCurrentArticleNow();
  const name=articleFileName();
  if(window.AndroidFile&&typeof AndroidFile.saveArticleFile==='function'){
    AndroidFile.saveArticleFile(editor.value,name);
    closeSideDrawer();
    return;
  }
  try{
    const blob=new Blob([editor.value],{type:'text/markdown;charset=utf-8'});
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);
    a.download=name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function(){URL.revokeObjectURL(a.href)},1000);
    closeSideDrawer();
  }catch(e){
    toast('Не удалось сохранить файл');
  }
}

window.onNativeArticleSaved=function(name){toast('Статья сохранена'+(name?': '+name:''))};
window.onNativeArticleSaveError=function(msg){toast(msg||'Не удалось сохранить статью')};
window.onNativeArticleExportCancelled=function(){toast('Сохранение файла отменено')};

editor.addEventListener('input',function(){
  scheduleArticleSave();
  updateCurrentArticleUi();
});

document.addEventListener('visibilitychange',function(){
  if(document.hidden)persistCurrentArticleNow();
});

window.addEventListener('beforeunload',persistCurrentArticleNow);
