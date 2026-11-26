#!/usr/bin/env python3
from pathlib import Path
import re

root = Path(__file__).resolve().parents[1]
www = root / 'app/src/main/assets/www'
js_dir = www / 'js'

errors = []

def require(cond, message):
    if not cond:
        errors.append(message)

spelling = (js_dir / '07-spelling.js').read_text(encoding='utf-8')
bootstrap = (js_dir / '12-bootstrap.js').read_text(encoding='utf-8')
main_activity = (root / 'app/src/main/java/ru/dzenprep/texteditor/MainActivity.java').read_text(encoding='utf-8')
html = (www / 'index.html').read_text(encoding='utf-8')
manifest = (root / 'app/src/main/AndroidManifest.xml').read_text(encoding='utf-8')
gradle = (root / 'app/build.gradle').read_text(encoding='utf-8')
all_js = '\n'.join(p.read_text(encoding='utf-8') for p in sorted(js_dir.glob('*.js')))

require('android.permission.INTERNET' not in manifest, 'Local-first app must not request Android INTERNET permission')
require('AndroidSpell.check(' not in all_js, 'Runtime JS must not call Yandex.Speller')
require('AndroidDzenAI' not in all_js, 'Runtime JS must not contain the external AI article bridge')
require(not (js_dir / '10-ai-dzen.js').exists(), 'External AI article checker must stay absent')
require(not re.search(r'"AndroidSpell"', main_activity), 'Native Yandex AndroidSpell bridge must be physically removed')
# Локальная орфография R2: движок и словарь внутри APK, без сети.
require('"AndroidSpelling"' in main_activity and 'HunspellSpellingBridge' in main_activity, 'Local Hunspell spelling bridge must be present')
require('HunspellSpellingEngine.java' in ' '.join(p.name for p in (root / 'app/src/main/java/ru/dzenprep/texteditor').glob('*.java')), 'Local Hunspell engine must exist')
require((root / 'app/src/main/cpp/native_hunspell_editor.cpp').exists(), 'Native Hunspell JNI source must exist')
require((root / 'tools/prepare_hunspell_assets.sh').exists(), 'Pinned dictionary preparation script must exist')
engine_java = (root / 'app/src/main/java/ru/dzenprep/texteditor/HunspellSpellingEngine.java').read_text(encoding='utf-8')
require('hunspell/ru_RU.aff' in engine_java and 'hunspell/ru_RU.dic' in engine_java, 'Dictionary assets must be read from the APK')
require('abiFilters' in gradle, 'Native spelling must declare supported ABIs')
require('http' not in (js_dir / '13-spelling.js').read_text(encoding='utf-8').replace('https://', ''), 'Spelling JS must not contain network calls')
require('speller.yandex.net' not in main_activity, 'Yandex.Speller endpoint must be physically removed')
require('HttpURLConnection' not in main_activity and 'java.net.' not in main_activity, 'Local-first MainActivity must not keep HTTP/networking code')
require('Яндекс.Спеллер' not in html, 'Yandex.Speller UI must be physically removed')
require('onlineSpelling' not in all_js and 'onlineSpelling' not in html, 'Online spelling state/UI must be physically removed')
require('dzenSmartRules' not in all_js and 'dzenSmartRules' not in html, 'Remote Dzen rules state/UI must be physically removed')
require('raw.githubusercontent.com/Ayuemin/dzen-text/main/rules/dzen-rules.json' not in all_js, 'Runtime must not download Dzen rules')
require('fetch(' not in all_js, 'Runtime editor JS must not make network fetch requests')
require('XMLHttpRequest' not in all_js, 'Runtime editor JS must not use XMLHttpRequest')
require('WebSocket' not in all_js, 'Runtime editor JS must not use WebSocket')
require('scheduleLocalAnalysis()' in bootstrap, 'Automatic local analysis must stay enabled')
require('AndroidSpell.check' not in spelling, 'Manual full check must not invoke AndroidSpell')
require((js_dir / '12-publish.js').exists(), 'Publication preflight module must exist')
require('AndroidPublish' in main_activity and 'ClipData.Item(plainValue, htmlValue)' in main_activity, 'Native publication clipboard bridge must stay present')
require('buildPublishHtml' in (js_dir / '02-text-tools.js').read_text(encoding='utf-8'), 'Publication must derive payload from rendered Markdown')
require(not (root / '.github/workflows/update-dzen-rules.yml').exists(), 'AI Dzen updater workflow must stay removed')
require(not (root / 'tools/update_dzen_rules.py').exists(), 'AI Dzen updater script must stay removed')
require('clearOnlineSpelling' not in all_js, 'Legacy spelling compatibility calls must stay removed')
require('spellNavState' not in all_js and 'closeSpellPanel' not in all_js and 'spellPanel' not in all_js, 'Legacy spelling panel navigation must stay removed')
require('id="sideBackdrop"' in html and 'sideBackdropClick(event)' in html, 'Side drawer backdrop must match the runtime handler')
require('sideDrawerBackdropClick' not in html, 'Stale side drawer backdrop handler must stay removed')
require('OpenRouter receives only' not in all_js, 'Built-in local rule pack must not retain remote-generator provenance')

require(not (js_dir / '12-markdown-toolbar.js').exists(), 'Retired Markdown toolbar module must stay removed')
require('js/12-markdown-toolbar.js' not in html, 'Retired Markdown toolbar script include must stay removed')
require('markdownToolbar' not in all_js and 'markdownToolbar' not in html, 'Retired Markdown toolbar state/UI must stay removed')
require('markdown-toolbar-visible' not in (www / 'css/editor-v2.css').read_text(encoding='utf-8'), 'Retired Markdown toolbar CSS must stay removed')
history = (js_dir / '12-history.js').read_text(encoding='utf-8')
require('function undoEdit()' in history and 'function redoEdit()' in history, 'Undo/Redo engine must stay available')
require('function saveVersionSnapshot' in history, 'Version history must stay available')

version_code = re.search(r'versionCode\s+(\d+)', gradle)
version_name = re.search(r"versionName\s+'([^']+)'", gradle)
require(version_code and int(version_code.group(1)) >= 48, 'Local-first build must upgrade installed v1.10.8')
require(version_name and version_name.group(1) == '1.12.0', 'Expected R2 versionName 1.12.0')

if errors:
    raise SystemExit('\n'.join('FAIL: ' + x for x in errors))
print('Local-first guard OK')
