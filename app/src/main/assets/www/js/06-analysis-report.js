function analysisVisibleAndHidden(type){
  const visible=currentAnalysis.issues.filter(x=>x.type===type).length;
  const hidden=Number(currentAnalysis.issueOverflow&&currentAnalysis.issueOverflow[type])||0;
  return {visible,hidden,total:visible+hidden};
}
function analysisOverflowNote(type){
  const n=analysisVisibleAndHidden(type);
  return n.hidden?'<div class="analysisOverflowNote">Показано '+n.visible+' из '+n.total+' однотипных замечаний. Остальные скрыты, чтобы не перегружать редактор.</div>':'';
}

function buildAnalysisReport(){analyzeText();const src=editor.value||'',a=currentAnalysis,lines=[];lines.push('ОТЧЁТ «ДЗЕН ТЕКСТ» ПО РЕДАКТОРСКОЙ ПРОВЕРКЕ');lines.push(`Создан: ${new Date().toLocaleString('ru-RU')}`);lines.push(`Всего замечаний: ${a.warningCount||0}; редакторских: ${a.editorCount||0}; типографические сигналы: ${a.aiStyleCount||0}; правила Дзена: ${a.dzenCount||0}.`);lines.push(`База правил Дзена: ${dzenRulesAvailable()?dzenRulesVersion():'пакет недоступен, правила не проверялись'}.`);if(a.overflowTotal){lines.push(`Важно: в интерфейсе сохранено ${a.issues.length} из ${a.warningCount} замечаний; ${a.overflowTotal} однотипных срабатываний скрыто для производительности.`)}lines.push('');lines.push('Используйте «Метку поиска», контекст и позицию, чтобы вручную проверить отмеченные места. Сигналы «Правила Дзена» означают повод проверить формулировку, а не установленное нарушение.');lines.push('');if(!a.issues.length){lines.push('Замечаний не найдено.');lines.push(analysisCoverageText());return lines.join('\n')}a.issues.forEach((i,n)=>{const start=Number.isFinite(i.start)?i.start:0,end=Number.isFinite(i.end)?i.end:start;let marker=cleanReportText(src.slice(start,end));if(!marker)marker=cleanReportText(i.word||i.title);let context=shortContext(src,start,end);lines.push(`${n+1}. [${reportTypeName(i.type)}] ${cleanReportText(i.title)}`);lines.push(`Метка поиска: «${marker}»`);if(context)lines.push(`Контекст: ${context}`);lines.push(`Позиция: символы ${start+1}–${Math.max(start+1,end)}`);if(Array.isArray(i.occurrences)&&i.occurrences.length>1)lines.push(`Совпадения: ${i.occurrences.slice(0,12).map(o=>(Number(o.start)||0)+1).join(', ')}${i.occurrences.length>12?' …':''}`);if(i.detail)lines.push(`Комментарий: ${cleanReportText(i.detail)}`);if(i.type==='dzen')lines.push(`Уровень: ${i.severity==='critical'?'высокий риск — проверить':'проверить вручную'}`);lines.push('')});return lines.join('\n')}
function copyPlainReport(text){const ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.left='-10000px';document.body.appendChild(ta);ta.select();let ok=false;try{ok=document.execCommand('copy')}catch(e){}ta.remove();return ok}
function copyAnalysisReport(){const text=buildAnalysisReport();if(copyPlainReport(text))toast('Отчёт с замечаниями скопирован');else toast('Не удалось скопировать отчёт')}
function saveAnalysisReport(){const text=buildAnalysisReport(),name=`Dzen-Text-report-${new Date().toISOString().slice(0,10)}.txt`;if(window.AndroidFile&&typeof AndroidFile.saveReport==='function'){AndroidFile.saveReport(text,name);return}try{const blob=new Blob([text],{type:'text/plain;charset=utf-8'}),a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1200);toast('Отчёт сохранён')}catch(e){toast('Не удалось сохранить отчёт')}}
window.onNativeReportSaved=(name)=>toast(`Отчёт сохранён${name?': '+name:''}`);window.onNativeReportError=(msg)=>toast(msg||'Не удалось сохранить отчёт');window.onNativeReportExportCancelled=()=>toast('Сохранение отчёта отменено');
function renderAnalysis(){const box=document.getElementById('analysisContent'),sum=document.getElementById('analysisSummary'),collapsed=document.getElementById('analysisCollapsedSummary'),a=currentAnalysis,ec=a.editorCount||0,ac=a.aiStyleCount||0,dc=a.dzenCount||0;sum.innerHTML=a.warningCount?`Редакторских замечаний: <b>${ec}</b> · типографических сигналов: <b>${ac}</b> · по правилам Дзена: <b>${dc}</b>.`:`<b>По локальным проверкам замечаний нет.</b> ${escapeHtml(analysisCoverageText())}`;if(sum&&typeof reviewSummaryText==='function')sum.innerHTML+=' <span class="smallNote spellStatusLine">'+escapeHtml(reviewSummaryText())+'</span>';else if(sum&&typeof spellStatusText==='function')sum.innerHTML+=' <span class="smallNote spellStatusLine">'+escapeHtml(spellStatusText())+'</span>';if(collapsed)collapsed.textContent=`${ec?'🔴':'🟢'} редакторских: ${ec} · ${dc?'🟠':'🟢'} Дзен: ${dc}`;document.querySelectorAll('.analysisFilter').forEach(b=>b.classList.toggle('active',b.dataset.mode===analysisMode));let html='';if(analysisMode==='all')html+=`<div class="analysisInfo"><div class="metric"><b>${a.metrics.headings?.length||0}</b><span>заголовков</span></div><div class="metric"><b>${a.metrics.avgSentence||0}</b><span>слов в среднем предложении</span></div><div class="metric"><b>${a.metrics.lists||0}</b><span>пунктов списков</span></div><div class="metric"><b>${a.metrics.links||0}</b><span>ссылок</span></div></div>`;if(analysisMode==='dzen'){const rows=a.issues.filter(x=>x.type==='dzen');html+=`<div class="analysisDzenNote">База правил: <b>${escapeHtml(dzenRulesAvailable()?dzenRulesVersion():'не загружена')}</b>. Совпадение означает только повод проверить фрагмент, а не установленное нарушение.</div>`;if(rows.length){const n=analysisVisibleAndHidden('dzen');html+=`<div class="analysisGroup"><div class="analysisTitle"><span>Возможные риски</span><span class="badge bad">${n.total}</span></div>${rows.map(issueHtml).join('')}${analysisOverflowNote('dzen')}</div>`;}else html+=a.dzenChecked?'<div class="analysisEmpty">Автоматические признаки риска по текущей базе не найдены.</div>':'<div class="analysisEmpty">Правила Дзена не проверены: пакет правил недоступен.</div>';html+=renderDzenManual();box.innerHTML=html;return}const reviewMode=analysisMode==='problems'&&typeof reviewGroups==='function';const groupList=reviewMode?reviewGroups():issueGroups();for(const g of groupList){const rows=a.issues.filter(x=>(reviewMode?reviewGroupTypes(g.id):[g.id]).includes(x.type));if(g.id==='heading'&&analysisMode==='all'){const hs=a.metrics.headings||[];html+=`<div class="analysisGroup"><div class="analysisTitle"><span>${g.name}</span><span class="badge ${analysisVisibleAndHidden(g.id).total?'bad':''}">${analysisVisibleAndHidden(g.id).total||'✓'}</span></div>`;if(!hs.length)html+='<div class="analysisRow"><span class="meta">Заголовков Markdown не найдено.</span></div>';else for(const h of hs){const bad=rows.find(r=>r.start===h.start);html+=bad?issueHtml(bad):`<button class="analysisRow jump" onclick="jumpTo(${h.start},${h.end})"><span class="ok">H${h.level} · ${h.text.length} знаков</span> ${escapeHtml(h.text)}<span class="meta">Нажмите, чтобы перейти к заголовку</span></button>`}html+='</div>';continue}if(!rows.length)continue;const n=analysisVisibleAndHidden(g.id);html+=`<div class="analysisGroup"><div class="analysisTitle"><span>${g.name}</span><span class="badge bad">${n.total}</span></div>${rows.map(issueHtml).join('')}${analysisOverflowNote(g.id)}</div>`}if(!a.warningCount)html+='<div class="analysisEmpty">Замечаний нет. '+escapeHtml(analysisCoverageText())+'</div>';box.innerHTML=html}
function issueHtml(i){
  if(i&&i.type==='spelling'&&typeof spellIssueHtml==='function')return spellIssueHtml(i);
  if(i&&i.type==='manual'&&typeof reviewManualHtml==='function')return reviewManualHtml(i);
  if(i&&typeof reviewGroupOf==='function'&&reviewGroupOf(i.type)==='read'&&typeof reviewReadHtml==='function')return reviewReadHtml(i);
  let sev=i.severity==='critical'?'Контроль':'Обратите внимание';
  if(i.type==='dzen')sev=i.severity==='critical'?'Высокий риск — проверить':'Проверить вручную';
  if(i.type==='aiStyle')sev='Типографический сигнал — проверить';
  const word=i.word?String(i.word):'';
  const idx=currentAnalysis.issues.indexOf(i);
  const sameType=currentAnalysis.issues.filter(x=>x.type===i.type).length;
  let click,cls,hint;
  if(i.type==='nearby'&&Number.isFinite(i.pairStart)){
    click=`openNearbyRepeat(${i.pairStart},${i.pairEnd},${i.start},${i.end},${i.firstSentenceStart},${i.firstSentenceEnd},${i.secondSentenceStart},${i.secondSentenceEnd},${JSON.stringify(word)})`;
    cls='analysisRow jump nearbyWord';
    hint='нажмите: показать оба повтора';
  }else if((i.type==='phrase'||i.type==='opening'||i.type==='aiStyle')&&Array.isArray(i.occurrences)&&i.occurrences.length>1){
    click=`openRepeatNavigator(${idx})`;
    cls='analysisRow jump';
    hint=`нажмите: листать ${i.occurrences.length} совпадений`;
  }else if(word&&i.type==='frequent'){
    click=`openReplacement(${i.start},${i.end},${JSON.stringify(word)})`;
    cls='analysisRow jump frequentWord';
    hint='нажмите: листать совпадения и выбрать замену';
  }else if(sameType>1){
    click=`openIssueNavigator(${idx})`;
    cls='analysisRow jump'+(i.type==='dzen'?' dzenRisk':'');
    hint=`нажмите: листать ${sameType} замечаний этого типа`;
  }else{
    click=`jumpTo(${i.start},${i.end})`;
    cls='analysisRow jump'+(i.type==='dzen'?' dzenRisk':'');
    hint='нажмите для перехода';
  }
  return `<button class="${cls}" onclick='${click.replace(/'/g,"&#39;")}'><span class="warn">${escapeHtml(i.title)}</span><span class="meta">${escapeHtml(i.detail||'')} · ${sev} · ${hint}</span></button>`;
}
