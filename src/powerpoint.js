// Loaded on first PowerPoint import only. No network font or conversion service.
import { parse, renderSlideToSvg, slideToSvgFile, groupSteps,
  hiddenBefore, staticHidden, validateZipArchive } from '@web-ppt/core';
import { prepareModernCharts } from '@web-ppt/core/modern-charts';
import { prepareAdvancedRendering } from '@web-ppt/core/advanced-rendering';
import { playGroup, playTransitionControlled, settledDeclaration } from '@web-ppt/viewer-core';
import { inflateSync, zipSync } from 'fflate';
import { mediaPool } from './media-pool.js';
import { indexDeck } from './fast-media.js';
import { inspectDeck, inspectForPreview, saveNotes } from './pptx-notes.js';
export { inspectDeck, saveNotes };

const bounded = (n, max) => Math.max(0, Math.min(Number(n) || 0, max));
const all = (el, selector) => Array.from(el.querySelectorAll(selector));
const mediaIn = view => view.media ||= all(view.layer,'audio,video');
// Media and animations belong to two different documents. Either may have
// been closed or detached between a user gesture and a completion callback.
function freeze(view) {
  for (const node of mediaIn(view)) {
    try { node.pause(); } catch {}
  }
}
function stop(handle, completed=false) {
  if (!handle) return;
  // Cancelling a finished group would pause a clip it just started.
  if (!completed) try { handle.cancel(); } catch {}
  for (const effect of handle.animations || []) {
    try { effect.cancel(); } catch {}
  }
}

// Respect delayed and "after previous" effects. A decoder or compositor can
// leave finished pending indefinitely; never let it stall the entire timeline.
function batchTimeout(steps) {
  let start=0, end=0, limit=0;
  for (const step of steps) {
    start=(step.trigger==='withPrev' ? start : step.trigger==='afterPrev' ? end : 0) + step.delayMs;
    end=start+step.durationMs;
    limit=Math.max(limit,end+(step.mediaCommand ? 8000 : 1200));
  }
  return Math.min(limit,2147483647);
}
// A browser may retain animation.finished after the view has timed out.
// Keep its late reactions independent of the slide tree and document.
function observeEffect(promise,gate) {
  Promise.resolve(promise).then(()=>gate.finish?.(true),()=>gate.finish?.(false));
}
function waitEffect(view,handle,ms) {
  return new Promise(resolve=>{
    const finish=ok=>{
      if (view.interrupt!==finish) return;
      view.interrupt=null;
      gate.finish=null;
      clearTimeout(timer);
      resolve(ok);
    };
    const gate={finish};
    const timer=setTimeout(finish,ms,false);
    view.interrupt=finish;
    try { observeEffect(handle.finished,gate); }
    catch { finish(false); }
  });
}

// Parse in an inert template and import only the drawing vocabulary. Never mount
// arbitrary slide HTML, script, external links or user-defined event handlers.
const tags = new Set(('svg defs title desc rect g path image circle ellipse polygon polyline line ' +
  'clipPath mask pattern marker use filter feBlend feComposite feComponentTransfer feFuncA feFuncB feFuncG feFuncR ' +
  'feColorMatrix feFlood feGaussianBlur feMerge feMergeNode feOffset feDropShadow feMorphology feTurbulence ' +
  'linearGradient radialGradient stop text textPath tspan a style foreignObject div span p br b i u s strong em ' +
  'sup sub table tr td th tbody thead video audio source').toLowerCase().split(' '));
function safeSlide(markup) {
  const holder = document.createElement('template');
  holder.innerHTML = markup;
  const svg = holder.content.querySelector('svg');
  if (!svg) throw Error('无法绘制此页');
  const nodes = [svg, ...all(svg, '*')];
  let assets = false, media = false;
  for (const node of nodes) {
    const tag = node.localName.toLowerCase();
    if (!tags.has(tag)) { node.remove(); continue; }
    if (tag==='image') assets = true;
    if (tag==='video' || tag==='audio') media = assets = true;
    if (tag === 'style' && (!/^\s*@font-face/i.test(node.textContent) ||
        /@import|https?:|javascript:|\\/i.test(node.textContent))) { node.remove(); continue; }
    for (const attr of [...node.attributes]) {
      const name = attr.localName.toLowerCase(), value = attr.value.trim();
      if (name === 'href' && tag === 'a' && /^https?:\/\//i.test(value))
        node.dataset.externalLink = value;
      if (/^on|^(?:name|target|srcset|autoplay|autofocus|tabindex|formaction|ping|download|contenteditable|data-external-link)$/.test(name) ||
          (/^(href|src|poster)$/.test(name) && (!/^(?:#|blob:|data:(?:image|video|audio)\/)/i.test(value) || tag==='a')) ||
          (name === 'style' && /@import|expression\(|\\|position\s*:\s*fixed/i.test(value)) ||
          (/url\s*\(/i.test(value) && /url\s*\(\s*['"]?(?![#'"]|blob:|data:)/i.test(value)))
        node.removeAttributeNode(attr);
    }
  }
  svg.style.cssText = 'width:100%;height:100%;display:block;overflow:hidden';
  return {svg, assets, media, count:nodes.length};
}

// OOXML interactive sequences are separate from the normal click timeline.
// Bind a sequence only if we can pair all its targets with the decoded steps.
function bindShapeTriggers(slide, raw) {
  const steps = slide.animations || [];
  if (!steps.length || !raw?.includes('interactiveSeq')) return 0;
  const doc = new DOMParser().parseFromString(raw,'application/xml');
  const nodes = Array.from(doc.getElementsByTagNameNS('*','cTn'));
  const effects = nodes.filter(n=>n.hasAttribute('presetClass'));
  const controls = new Map();
  if (effects.length !== steps.length || !effects.every((el,i) =>
      +el.getElementsByTagNameNS('*','spTgt')[0]?.getAttribute('spid')===steps[i].target)) return 0;
  for (const seq of nodes.filter(n=>n.getAttribute('nodeType')==='interactiveSeq')) {
    const start = Array.from(seq.childNodes).find(n=>n.localName==='stCondLst');
    if (!start) continue;
    const click = Array.from(start.childNodes).find(n=>n.localName==='cond' && n.getAttribute('evt')==='onClick');
    const id = Number(click?.getElementsByTagNameNS('*','spTgt')[0]?.getAttribute('spid'));
    if (!Number.isInteger(id) || id<=0) continue;
    for (const node of Array.from(seq.getElementsByTagNameNS('*','cTn')))
      if (node.hasAttribute('presetClass')) controls.set(node,id);
  }
  effects.forEach((el,i)=>{ if (controls.has(el)) steps[i].button = controls.get(el); });
  return new Set(controls.values()).size;
}

// Give each targeted paragraph a separate animation identity. Removing the
// paragraph range would otherwise hide every other bullet of the same shape.
function separateParagraphs(svg, raw) {
  const targets = new Map();
  let uid = -1;
  return raw.map(group => group.flatMap(step => {
    if (!step.paragraphRange) return [step];
    const key = step.target;
    if (!targets.has(key)) {
      const box = svg.querySelector('[data-el="'+key+'"]');
      const list = box ? all(box, 'foreignObject > div > div') : [];
      targets.set(key, list.map(node => {
        node.dataset.el = String(uid);
        node.style.transformOrigin = 'center';
        return uid--;
      }));
    }
    const {start,end} = step.paragraphRange;
    const ids = targets.get(key).slice(start, end + 1);
    return ids.length ? ids.map((target,i) => ({...step, target, paragraphRange:undefined,
      trigger:i?'withPrev':step.trigger, delayMs:i?0:step.delayMs})) : [step];
  }));
}

// Only inert <template> contents and immutable timing plans are shared.
// Each host imports its own tree and binds media only after the page is chosen.
// Bound both the number of pages and the cost of retaining detailed diagrams.
function slideTemplates(pres) {
  const cache = new Map(), skip = new Set();
  const budget = 6 * 1024 * 1024;
  let used = 0, closed = false;
  function get(id, speculative=false) {
    if (closed || !Number.isInteger(id) || id<1 || id>pres.slides.length) return;
    const hit = cache.get(id);
    if (hit) {
      cache.delete(id);
      cache.set(id,hit);
      return hit;
    }
    if (speculative && skip.has(id)) return;
    const slide = pres.slides[id-1];
    const markup = renderSlideToSvg(pres,slide,{media:'player',includeNotes:false});
    if (speculative && markup.length>524288) { skip.add(id); return; }
    const plan = safeSlide(markup);
    const groups = [], buttons = new Map();
    let steps = 0;
    for (const batch of separateParagraphs(plan.svg,groupSteps(slide.animations))) {
      const buckets = new Map();
      steps += batch.length;
      for (const step of batch) {
        const button = step.button || 0;
        if (!buckets.has(button)) buckets.set(button,[]);
        buckets.get(button).push(step);
      }
      for (const [button,group] of buckets) {
        if (!button) { groups.push(group); continue; }
        if (!buttons.has(button)) buttons.set(button,[]);
        buttons.get(button).push(group);
      }
    }
    for (const el of all(plan.svg,'[data-slide],[data-external-link],[data-media-toggle]'))
      el.style.cursor='pointer';
    Object.assign(plan,{groups, buttons, hasExit:groups.some(g=>g.some(step=>step.kind==='exit')),
      cost:markup.length*2 + plan.count*768 + steps*128});
    if (plan.cost>budget/3 || markup.length>524288) skip.add(id);
    else {
      while (cache.size>=8 || used+plan.cost>budget) {
        const key = cache.keys().next().value;
        used -= cache.get(key).cost;
        cache.delete(key);
      }
      cache.set(id,plan);
      used += plan.cost;
    }
    return plan;
  }
  return {
    get,
    warm(id) {
      try { get(id,true); }
      catch { skip.add(id); } // A foreground attempt can still use the normal fallback.
      return cache.has(id);
    },
    isWarm:id=>cache.has(id),
    clear() { closed=true; cache.clear(); skip.clear(); used=0; },
  };
}

// Replace deferred local URLs before connecting the SVG. Compressed GIFs
// resume here. Videos with a poster can wait until the first play request.
const queuedPlays=new WeakMap();
function bindDeferred(layer,pool,preview,hooks,signal) {
  for (const el of all(layer,'image,video,audio')) {
    const image=el.localName==='image';
    for (const attr of image ? ['href'] : ['poster','src']) {
      const url=el.getAttribute(attr);
      if (!pool.has(url)) continue;
      el.removeAttribute(attr);
      const load=()=>pool.load(url,signal).then(src=>{
        if (signal?.aborted || !el.isConnected) throw new DOMException('Closed','AbortError');
        el.setAttribute(attr,src);
      });
      if (attr!=='src') {
        load().catch(e=>{if (el.isConnected) hooks.warn('无法打开此图片');});
        continue;
      }
      const play=el.play.bind(el), pause=el.pause.bind(el);
      let ready;
      const prepare=()=>ready ||= load().catch(error=>{ready=null;throw error;});
      // The same clip can receive timeline and mirror play commands while it
      // is still inflating. A pause must invalidate even a not-yet-started play.
      el.play=()=>{
        if (signal?.aborted) return Promise.reject(new DOMException('Closed','AbortError'));
        if (queuedPlays.has(el)) return queuedPlays.get(el);
        const task=prepare().then(()=>{
          if (queuedPlays.get(el)===task && el.isConnected && !signal?.aborted) return play();
        }).finally(()=>{
          if (queuedPlays.get(el)===task) queuedPlays.delete(el);
        });
        queuedPlays.set(el,task);
        return task;
      };
      el.pause=()=>{queuedPlays.delete(el);pause();};
      if (!preview || (!el.poster && el.localName==='video')) {
        prepare().catch(()=>{ if (el.isConnected) hooks.warn('无法读取嵌入媒体'); });
      }
    }
  }
}
function makeLayer(root, plan, ratio, remote) {
  const doc = root.ownerDocument;
  const host = doc.createElement('div');
  host.className = 'ppt-frame';
  host.style.cssText = 'position:absolute;inset:0;overflow:hidden;background:white;margin:auto;' +
    (remote ? 'width:min(100vw,'+(ratio*100)+'vh);height:min(100vh,'+(100/ratio)+'vw)' : '');
  const shadow = host.attachShadow({mode:'open'});
  const layer = doc.createElement('div');
  layer.style.cssText = 'position:absolute;inset:0;background:white;line-height:normal;letter-spacing:normal;color:black;user-select:none';
  const art = doc.importNode(plan.svg, true);
  layer.append(art);
  shadow.append(layer);
  // The presenter is the sound source. The remote screen only mirrors video.
  const media = plan.media ? all(layer,'audio,video') : [];
  for (const el of media) {
    el.muted = remote;
    el.playsInline = true;
    el.preload = el.poster && !remote ? 'none' : el.localName === 'audio' ? 'none' : 'metadata';
    if (remote) el.controls = false;
  }
  const lifetime=plan.assets || plan.media ? new AbortController() : null;
  return {root,host,layer,remote,media,lifetime,animation:null,transition:null};
}

// Put the play affordance over the poster, inside its own foreignObject.
// Native controls take over after playback starts. Nothing is added to print,
// thumbnail or audience surfaces.
function videoPoster(el, hooks) {
  const doc = el.ownerDocument, box = el.parentElement;
  const button = doc.createElement('button');
  button.type = 'button';
  button.dataset.playVideo = '';
  button.title = '播放视频';
  button.setAttribute('aria-label',button.title);
  box.style.position = 'relative';
  button.style.cssText = 'all:initial;position:absolute;inset:0;cursor:pointer;display:grid;place-items:center;background:transparent';
  const disc = doc.createElement('span');
  disc.style.cssText = 'display:grid;place-items:center;box-sizing:border-box;width:13%;min-width:25px;max-width:76px;aspect-ratio:1;border-radius:50%;color:white;background:#17213199;box-shadow:0 2px 10px #0002,inset 0 0 0 1px #ffffff40;transition:background .15s';
  const tip=doc.createElement('span');
  tip.style.cssText='width:35%;height:39%;background:white;clip-path:polygon(8% 0,98% 50%,8% 100%);margin-left:9%';
  disc.append(tip);
  button.append(disc);
  button.onmouseenter = () => disc.style.background = '#172131c9';
  button.onmouseleave = () => disc.style.background = '#17213199';
  button.onfocus = () => disc.style.outline = '3px solid #9fc4ff';
  button.onblur = () => disc.style.outline = '';
  button.onclick = event => {
    event.stopPropagation();
    if (!hooks.ready()) return;
    if (button.disabled) return;
    button.disabled=true;
    disc.style.opacity='.6';
    button.style.cursor='progress';
    el.play().catch(err=>{
      if (err.name !== 'AbortError' && el.isConnected) hooks.warn('浏览器无法播放此视频，请检查编码格式');
    }).finally(()=>{
      button.disabled=false;
      disc.style.opacity='';
      button.style.cursor='pointer';
    });
  };
  el.controls = false;
  el.addEventListener('play',()=>{
    button.style.display = 'none';
    el.controls = true;
  });
  el.addEventListener('ended',()=>{
    button.style.display = 'grid';
    el.controls = false;
  });
  box.append(button);
}

function settle(view, groups, cursor) {
  if (!groups.length) return;
  const hidden = hiddenBefore(groups, cursor);
  if (!view.nodes) {
    const targets = new Set();
    for (const group of groups) for (const step of group) targets.add(step.target);
    view.nodes = new Map();
    for (const el of all(view.layer,'[data-el]')) {
      const key = +el.dataset.el;
      if (targets.has(key)) view.nodes.set(key,{el,style:el.style.cssText});
    }
  }
  for (const [key,{el,style}] of view.nodes) {
    if (el.style.cssText!==style) el.style.cssText = style;
    if (hidden.has(key)) el.style.visibility='hidden';
  }
  for (let i=0; i<cursor; i++) for (const step of groups[i]) {
    const el = view.nodes.get(step.target)?.el;
    if (!el) continue;
    // Invalid paths in a single shape must not hide the remaining bullets.
    try { Object.assign(el.style,settledDeclaration(step)); } catch {}
  }
}
function endTransition(view) {
  if (!view.transition && !view.outgoing) return;
  view.interrupt?.(false);
  stop(view.transition);
  view.transition = null;
  unmount(view.outgoing);
  view.outgoing = null;
}
function endGroup(view,completed=false) {
  if (!view.animation) return;
  view.interrupt?.(false);
  stop(view.animation,completed);
  view.animation=null;
}
function unmount(view) {
  if (!view || view.disposed) return;
  view.disposed=true;
  endGroup(view);
  endTransition(view);
  freeze(view);
  try { view.host.remove(); } catch {}
  for (const el of mediaIn(view)) {
    try {
      el.removeAttribute('src');
      el.removeAttribute('poster');
      for (const child of el.querySelectorAll?.('source') || []) child.removeAttribute('src');
      el.load();
    } catch {}
  }
  // Both displays may lease the same decompressed video. Release only this
  // view, after its decoder has stopped, including failed staged mounts.
  view.lifetime?.abort();
  view.nodes?.clear();
  view.media=[];
  // Detached elements can survive a few frames inside the compositor.
  // Do not retain the large SVG subtree through those transient references.
  try { view.layer.replaceChildren?.(); } catch {}
}

// If the browser throws inside playGroup before returning a handle, roll
// back partial Web Animations using only the affected slide's isolated tree.
function clearPartialEffects(view) {
  for (const root of [view.host,view.layer]) {
    try {
      for (const effect of root.getAnimations({subtree:true})) {
        effect.finished?.catch(()=>{});
        effect.cancel();
      }
    } catch {}
  }
}

// One cursor, two views. No notes, form controls or preferences are sent to the
// audience. Timing is advanced once even when both windows receive a repaint.
class Playback {
  constructor(pres, hooks, pool, templates) {
    this.templates = templates;
    this.pool = pool;
    this.pres = pres;
    this.hooks = hooks;
    this.views = [];
    this.groups = [];
    this.triggers = new Map();
    this.initial = this.cursor = 0;
    this.generation = 0;
  }
  get done() { return Math.max(0,this.cursor-this.initial); }
  get total() { return this.groups.length-this.initial; }
  get svg() { return this.plan?.svg; }
  reset() {
    this.generation++;
    clearTimeout(this.timer);
    this.views.forEach(unmount);
    this.views = [];
    this.plan = null;
    this.id = 0;
    this.poster = false;
    this.triggers.clear();
    this.groups = [];
    this.initial = this.cursor = 0;
  }
  pause() {
    ++this.generation;
    clearTimeout(this.timer);
    for (const view of this.views) {
      endTransition(view);
      if (view.animation) {
        endGroup(view);
        settle(view,...this.snapshot());
      }
      freeze(view);
    }
  }
  previewStep(reverse=false) {
    if (!this.groups.length || !this.hooks.preview) return false;
    if (reverse && (this.poster || !this.cursor)) return false;
    if (this.poster || (!reverse && this.cursor === this.groups.length)) {
      this.poster = false;
      this.cursor = 0;
      for (const control of this.triggers.values()) control.done = 0;
    }
    return this.advance(reverse ? -1 : 1);
  }
  snapshot(cursor = this.cursor, state=this) {
    // Show all ordinary bullets while editing. A reveal/replacement sequence
    // must start with its first frame to avoid overlapping layers.
    if (state.poster && !state.triggers.size && !state.hasExit)
      return [[],0];
    if (!state.triggers.size) return [state.groups,cursor];
    const past = state.groups.slice(0,cursor), pending = state.groups.slice(cursor);
    for (const {groups,done} of state.triggers.values()) {
      past.push(...groups.slice(0,done));
      pending.push(...groups.slice(done));
    }
    return [past.concat(pending),past.length];
  }
  trigger(button) {
    const control = this.triggers.get(button);
    if (!control || !control.groups.length) return false;
    if (control.done >= control.groups.length) control.done = 0;
    const snapshot = this.snapshot();
    const group = control.groups[control.done++];
    return this.play(group,snapshot);
  }
  syncMedia(only=-1) {
    const local = this.views.find(v=>!v.remote), remote = this.views.find(v=>v.remote);
    if (!local || !remote) return;
    const originals=mediaIn(local), copies=mediaIn(remote);
    const end=only<0 ? originals.length : Math.min(only+1,originals.length);
    for (let index=Math.max(0,only);index<end;index++) {
      const copy = copies[index];
      if (!copy) continue;
      try {
        this.syncClip(originals[index],copy);
      } catch { /* A detached or undecodable clip cannot block other clips. */ }
    }
  }
  syncClip(el,copy) {
    if (!copy.muted) copy.muted=true;
    if (copy.playbackRate!==el.playbackRate) copy.playbackRate=el.playbackRate;
    // Avoid judder while playing. Once paused or seeking, align to the
    // actual timestamp so a paused diagram shows the same frame on both.
    if (el.paused && (!copy.paused || queuedPlays.has(copy))) copy.pause();
    const tolerance = el.paused || el.seeking ? .0001 : .2;
    if ((el.paused && el.seeking && !copy.seeking) || Math.abs(copy.currentTime-el.currentTime) > tolerance)
      copy.currentTime = el.currentTime;
    if (!el.paused && copy.paused && !queuedPlays.has(copy)) copy.play().catch(()=>{});
  }
  attach(root, remote, state=this) {
    const view = makeLayer(root,state.plan,this.pres.width/this.pres.height,remote);
    try {
      if (state.plan.assets)
        bindDeferred(view.layer,this.pool,this.hooks.preview,this.hooks,view.lifetime.signal);
      this.bindView(view,state);
      root.insertBefore(view.host,root.querySelector(remote ? '#marks' : '.ink'));
      state.views.push(view);
      return view;
    } catch(error) {
      unmount(view);
      throw error;
    }
  }
  bindView(view,state) {
    const {layer,remote} = view;
    const listeners=view.lifetime ? {signal:view.lifetime.signal} : undefined;
    for (const id of state.triggers.keys()) {
      const control = layer.querySelector('[data-el="'+id+'"]');
      if (control) control.style.cursor='pointer';
    }
    settle(view,...this.snapshot(state.cursor,state));
    if (!remote) for (const el of view.media) {
      if (el.localName === 'video' && this.hooks.preview) videoPoster(el,this.hooks);
      // The clock can run slightly ahead of the last frame presented at
      // pause. Seek both decoders to that clock, just as on a manual scrub.
      if (el.localName === 'video' && !this.hooks.preview) el.addEventListener('pause',()=>{
        if (el.paused && !el.ended && !el.seeking && el.isConnected && el.readyState>=2 &&
            Number.isFinite(el.duration) && this.views.includes(view) && this.views.some(v=>v.remote)) {
          try { el.currentTime = Math.round(el.currentTime*1000)/1000; } catch {}
        }
      },listeners);
      el.addEventListener('error',()=>{
        if (el.isConnected && el.getAttribute('src')) this.hooks.warn('此媒体无法解码，请检查文件或浏览器支持的格式');
      },{...listeners,once:true});
    }
    if (!remote && !this.hooks.preview) view.media.forEach((el,index)=>{
      const sync=()=>{ if (this.views.includes(view)) this.syncMedia(index); };
      for (const name of ['play','pause','seeking','seeked','ratechange','timeupdate'])
        el.addEventListener(name,sync,listeners);
    });
    layer.addEventListener('click',event=>{
      event.stopPropagation();
      if (!this.views.includes(view) || (this.hooks.ready && !this.hooks.ready())) { event.preventDefault(); return; }
      // Leave native transport controls (including seek and volume) intact.
      // The presenter's media events synchronize the muted audience copy.
      if (!remote && event.target.closest('video[controls],audio[controls]')) return;
      event.preventDefault();
      if (this.hooks.preview && event.detail > 1) return;
      for (const el of event.composedPath()) {
        if (el===layer) break;
        if (el.dataset && this.trigger(+el.dataset.el)) return;
      }
      const item=event.target.closest('[data-slide],[data-external-link],[data-media-toggle],video,audio');
      if (!item) return this.hooks.click(remote);
      if (item.dataset.slide) return this.hooks.jump(item.dataset.slide);
      if (item.dataset.externalLink) return this.hooks.link(item.dataset.externalLink);
      const el = item.matches('video,audio') ? item : item.querySelector('audio,video');
      if (!el) return;
      const local = this.views.find(v=>!v.remote);
      const player = remote && local ? local.media[view.media.indexOf(el)] : el;
      if (!player) return;
      if (player.paused) player.play().catch(error=>{
        if (error?.name!=='AbortError' && this.views.includes(view))
          this.hooks.warn?.('当前浏览器无法播放此媒体');
      });
      else player.pause();
    },listeners);
  }
  remote(root) {
    const old = this.views.find(v=>v.remote);
    if (old && old.root===root && old.host.parentNode===root) return;
    // If replacement fails, keep the original projection intact.
    if (root && this.svg) this.attach(root,true);
    if (old) {
      this.views=this.views.filter(v=>v!==old);
      unmount(old);
    }
    if (root) this.syncMedia();
  }
  show(id, local, remote, direction, frozen = false) {
    clearTimeout(this.timer);
    const seq=++this.generation;
    const prev=this.views;
    const staged={views:[],id,triggers:new Map(),poster:!!this.hooks.preview};
    let fx;
    try {
      const slide=this.pres.slides[id-1];
      const plan=this.templates.get(id);
      staged.plan=plan;
      staged.groups=plan.groups;
      for (const [button,groups] of plan.buttons) staged.triggers.set(button,{groups,done:0});
      staged.hasExit=staged.poster && plan.hasExit;
      const trigger=plan.groups[0]?.[0]?.trigger;
      staged.initial=!staged.poster && trigger && trigger!=='click' ? 1 : 0;
      staged.cursor=direction<0 ? plan.groups.length : 0;
      fx=direction>0 && !this.hooks.reduced() && !this.hooks.skipTransition?.() ? slide.transition : null;
      if (local) this.attach(local,false,staged);
      if (remote) this.attach(remote,true,staged);
    } catch(error) {
      staged.views.forEach(unmount);
      this.pause();
      throw error;
    }
    // Commit only after both DOM trees are ready. There is no paint or
    // asynchronous yield between staging, committing and retiring old hosts.
    Object.assign(this,staged);
    const transitions=[];
    for (const old of prev) {
      const current=this.views.find(v=>v.root===old.root);
      if (!current || !fx || ['none','cut'].includes(fx.type)) { unmount(old); continue; }
      endGroup(old); endTransition(old); freeze(old);
      old.host.style.pointerEvents='none';
      current.outgoing=old;
      const morph=fx.type==='morph', durationMs=bounded(fx.durationMs,15000);
      try {
        const handle=playTransitionControlled(morph?old.layer:old.host,morph?current.layer:current.host,
          {...fx,durationMs});
        current.transition=handle;
        transitions.push(waitEffect(current,handle,durationMs+800).then(()=>{
          if (current.transition===handle) endTransition(current);
        }));
      } catch {
        clearPartialEffects(current);
        endTransition(current);
      }
    }
    this.hooks.update(this);
    if (frozen || this.poster) return;
    this.scheduleAfter(transitions,seq);
  }
  scheduleAfter(effects,seq) {
    // A failed compositor or a detached display cannot reject a later turn.
    Promise.allSettled(effects).then(()=>{
      if (seq===this.generation) this.schedule();
    }).catch(()=>{
      if (seq===this.generation) this.hooks.warn?.('自动播放已暂停，可手动继续');
    });
  }
  schedule() {
    clearTimeout(this.timer);
    if (!this.id || this.views.some(v=>v.animation || v.transition)) return;
    // Resume an automatic first batch interrupted by a display disconnect.
    if (this.initial && !this.cursor) return this.advance(1);
    const delay=this.pres.slides[this.id-1]?.transition?.advanceAfterMs;
    if (!Number.isFinite(delay) || delay<0 || this.cursor<this.groups.length) return;
    const enabled=()=>this.hooks.autoEnabled?.() ?? this.hooks.auto();
    if (!enabled()) return;
    const seq=this.generation;
    // A modal, live note edit or pen stroke may outlive the configured delay.
    // Keep one bounded wake-up until the presenter can safely advance again.
    let timer;
    const wake=()=>{
      if (this.timer!==timer || seq!==this.generation || !enabled() ||
          this.views.some(v=>v.animation || v.transition)) return;
      if (this.hooks.auto()) this.hooks.next();
      else this.timer=timer=setTimeout(wake,400);
    };
    this.timer=timer=setTimeout(wake,Math.max(100,Math.min(delay,2147483647)));
  }
  advance(direction) {
    if (direction > 0 && this.cursor >= this.groups.length ||
        direction < 0 && this.cursor <= this.initial) return false;
    const before = this.snapshot();
    const batch = direction>0 ? this.groups[this.cursor] : null;
    this.cursor += direction;
    return this.play(batch,before);
  }
  play(batch,before) {
    clearTimeout(this.timer);
    const seq=++this.generation;
    const reduced=this.hooks.reduced();
    const steps=batch?.map(step=>({...step,
      durationMs:reduced ? 1 : bounded(step.durationMs,120000),
      delayMs:reduced ? 0 : bounded(step.delayMs,600000)}));
    const timeout=steps && batchTimeout(steps);
    const after=this.snapshot();
    const work=this.views.map(view=>{
      endTransition(view);
      endGroup(view);
      if (!steps) { settle(view,...after); return; }
      try {
        settle(view,...before);
        const handle=playGroup(view.layer,steps);
        view.animation=handle;
        return waitEffect(view,handle,timeout).then(ok=>{
          if (view.animation!==handle || seq!==this.generation) return;
          endGroup(view,ok);
          settle(view,...after);
          if (!ok && !view.remote && steps.some(s=>s.mediaCommand))
            this.hooks.warn?.('请点击媒体手动播放');
        });
      } catch {
        // Fall through to the requested cursor without skipping a step.
        endGroup(view);
        clearPartialEffects(view);
        settle(view,...after);
      }
    });
    this.hooks.update(this);
    if (batch) this.scheduleAfter(work,seq);
    return true;
  }
}

// The browser and its thumbnail worker use the same bundled module. This
// also works for the single-file offline build, whose import URL is a Blob.
const thumbnailWorkerName = 'eliune-ppt-thumbnails';
const inThumbnailWorker = typeof document === 'undefined' &&
  typeof self !== 'undefined' && self.name === thumbnailWorkerName;

// Decode runs even when the tab rendering the audience window is backgrounded.
// A cancelled page must release the scheduler slot without waiting for the
// browser's image decoder to finish or relying on another animation frame.
async function decodeImage(img,url,job,timeout) {
  let timer, task;
  try {
    const cancel = new Promise((resolve,reject)=>{
      task={cancel() {
        if (job) job.cancelled=true;
        resolve(false);
      }};
      if (job) job.task=task;
      timer=setTimeout(()=>reject(Error('Image decode timed out')),timeout);
    });
    img.src=url;
    const success=await Promise.race([img.decode().then(()=>true),cancel]);
    if (!success) img.removeAttribute?.('src');
    return success;
  } catch(error) {
    img.removeAttribute?.('src');
    throw error;
  } finally {
    clearTimeout(timer);
    if (job?.task===task) job.task=null;
  }
}

// createImageBitmap has no abort signal. Stop awaiting it when navigating
// away and dispose of any late bitmap without drawing it into another slide.
async function posterBitmap(blob,work) {
  let timer, expired=false;
  const stop=new Promise((_,reject)=>{
    work.task={cancel() {
      expired=true;
      reject(Error('Poster cancelled'));
    }};
    timer=setTimeout(()=>{
      expired=true;
      reject(Error('Poster decode timed out'));
    },1200);
  });
  try {
    const decoded=createImageBitmap(blob).then(bitmap=>{
      if (expired) bitmap.close?.();
      else return bitmap;
    });
    return await Promise.race([decoded,stop]);
  } finally {
    clearTimeout(timer);
    work.task=null;
  }
}

// A shared poster may be requested by more than one view. Release the
// decoder only after the last consumer leaves. Never join an aborted load
// on an immediate jump back to the same page.
async function waitPoster(entry,job) {
  if (!entry.abort) return entry.promise;
  entry.users++;
  let task;
  try {
    if (!job) return await entry.promise;
    const cancelled=new Promise(resolve=>{
      job.task=task={cancel() {
        if (job.task!==task) return;
        job.cancelled=true;
        job.task=null;
        if (!--entry.users) entry.abort?.();
        resolve('');
      }};
    });
    return await Promise.race([entry.promise,cancelled]);
  } finally {
    if (!job || job.task===task) {
      if (job) job.task=null;
      entry.users--;
    }
  }
}

// Small previews never inline entire GIFs, video streams or embedded font files.
// Decode one image frame off the main thread where createImageBitmap is available.
// A single per-document LRU shares repeated backgrounds and image references.
async function stillFrame(url, posters, pool, job) {
  const cached = posters.get(url);
  if (cached) {
    posters.delete(url);
    posters.set(url,cached);
    return waitPoster(cached,job);
  }
  const work={}, entry={size:0,users:0};
  const lease=typeof AbortController==='function' ? new AbortController() : null;
  entry.abort=()=>{
    if (posters.get(url)===entry) posters.delete(url);
    work.cancelled=true;
    work.task?.cancel();
    lease?.abort();
  };
  entry.promise = (async()=>{
    const source=pool.has?.(url) ? await pool.load(url,lease?.signal) : url;
    if (work.cancelled) return '';
    const blob = pool.read?.(source) ?? await (await fetch(source,{signal:lease?.signal})).blob();
    if (work.cancelled || !/^image\//i.test(blob.type)) return '';
    // SVG support in createImageBitmap differs between browsers. A small
    // vector image can remain a passive data-URI inside the final SVG.
    if (inThumbnailWorker && blob.type.startsWith('image/svg+xml') && blob.size<524288)
      return new FileReaderSync().readAsDataURL(blob);
    let frame;
    try {
      frame = await posterBitmap(blob,work);
    } catch (error) {
      if (work.cancelled) return '';
      // This same background may occur on every slide. Route repeats to
      // the browser's Image fallback without another worker timeout.
      if (inThumbnailWorker) { entry.localOnly=true; throw error; }
      frame = new Image();
      try { if (!await decodeImage(frame,source,work,1800)) return ''; } catch { return ''; }
    }
    try {
      if (work.cancelled) return '';
      const scale = Math.min(1,512/Math.max(frame.width,frame.height));
      const w = Math.max(1,Math.round(frame.width*scale));
      const h = Math.max(1,Math.round(frame.height*scale));
      const thumb = inThumbnailWorker ? new OffscreenCanvas(w,h) : document.createElement('canvas');
      if (!inThumbnailWorker) { thumb.width=w; thumb.height=h; }
      const ctx = thumb.getContext('2d');
      ctx.drawImage(frame,0,0,thumb.width,thumb.height);
      if (inThumbnailWorker) {
        const tiny = await thumb.convertToBlob(blob.type==='image/jpeg'
          ? {type:'image/jpeg',quality:.76} : {type:'image/webp',quality:.82});
        return new FileReaderSync().readAsDataURL(tiny);
      }
      const data = thumb.toDataURL('image/webp',.82);
      thumb.width=1;
      return data;
    } finally { frame.close?.(); }
  })().finally(()=>{ entry.abort=null; lease?.abort(); }).then(data=>{
    // Bound the actual encoded payload too, since a small transparent image
    // can cost much more than a typical photo on the same slide.
    if (posters.get(url)===entry) {
      if (!data) posters.delete(url);
      entry.size=data.length;
      let bytes=0;
      for (const value of posters.values()) bytes+=value.size;
      for (const [key,item] of posters) {
        if (bytes<=4*1024*1024) break;
        bytes-=item.size;
        posters.delete(key);
      }
    }
    return data;
  }).catch(error=>{
    if (!entry.localOnly && posters.get(url)===entry) posters.delete(url);
    if (!inThumbnailWorker) return '';
    throw error;
  });
  posters.set(url,entry);
  if (posters.size>40) posters.delete(posters.keys().next().value);
  return waitPoster(entry,job);
}
async function thumbnail(pres,slide,hiddenElements,posters,job,pool) {
  const svg = renderSlideToSvg(pres,slide,{textMode:'svg',media:'badge',hiddenElements,includeNotes:false});
  const re=/(<image\b[^>]*?\bhref=")(blob:[^"]+)"/g;
  const assets=new Map();
  for (const [, ,src] of svg.matchAll(re)) {
    if (job?.cancelled) return null;
    if (!assets.has(src)) assets.set(src,await stillFrame(src,posters,pool,job));
  }
  if (job?.cancelled) return null;
  return svg.replace(re,(_,prefix,key)=>prefix+assets.get(key)+'"');
}

// Raster previews are kept in Eliune's normal pixel-bounded page cache.
// SVG images are decoded as non-interactive images, never as active documents.
function previewHidden(slide) {
  const groups = groupSteps(slide.animations);
  const startsWithExit = groups.some(group=>group.some(effect=>effect.kind==='exit'));
  return [...(startsWithExit ? hiddenBefore(groups,0) : staticHidden(slide))];
}
async function raster(pres, slide, width, posters, job, pool) {
  const hidden = previewHidden(slide);
  const small = width<=640 && typeof createImageBitmap==='function';
  if (job?.cancelled) return null;
  const data = small
    ? await thumbnail(pres,slide,hidden,posters,job,pool)
    : await pool.images(slide,()=>job?.cancelled ? null : slideToSvgFile(pres,slide,hidden),job);
  return rasterSvg(pres,width,data,job);
}
async function rasterSvg(pres,width,data,job) {
  if (!data || job?.cancelled) return null;
  width = Math.round(Math.min(width,Math.sqrt(10000000*pres.width/pres.height)));
  const height = Math.max(1,Math.round(width*pres.height/pres.width));
  data = data.replace(/<svg\b[^>]*>/, tag=>tag.replace(/\s(?:width|height)="[^"]*"/g,'')
    .replace('<svg ', '<svg width="'+width+'" height="'+height+'" '));
  const url = URL.createObjectURL(new Blob([data],{type:'image/svg+xml'}));
  try {
    const img = new Image();
    if (!await decodeImage(img,url,job,width<=640 ? 1800 : 5000) || job?.cancelled) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx=canvas.getContext('2d');
    if (!ctx || ctx.isContextLost?.()) throw Error('Canvas unavailable');
    ctx.drawImage(img,0,0,width,height);
    if (ctx.isContextLost?.()) throw Error('Canvas lost while drawing slide');
    return canvas;
  } finally { URL.revokeObjectURL(url); }
}

// Rendering helpers also inline resources for thumbnails. Discard linked
// resources before either the raster or the DOM path can request them.
function localAssets(value, seen=new WeakSet()) {
  if (!value || typeof value!=="object" || ArrayBuffer.isView(value) || seen.has(value)) return;
  seen.add(value);
  for (const [key,child] of Object.entries(value)) {
    if (typeof child==="string" && /^(src|poster|url|source)$/i.test(key) &&
        !/^(?:blob:|data:|#)/i.test(child)) value[key]="";
    else if (typeof child==="object") localAssets(child,seen);
  }
}

const clipPart = /^ppt\/media\/.*\.(?:mp4|mov|m4v|avi|ogv|webm|wmv|mpg|mpeg|wav|mp3|m4a|ogg|oga|wma|aac|mid|midi)$/i;

// Large decks stay file-backed. Only a tightly bounded metadata package is
// reconstructed for the thumbnail reader. Each image is opened on demand,
// downsampled and released. No original image blobs are retained in this
// worker's slide model. The main renderer still sees the exact source file.
function sparseThumbnailSource(file,ranges) {
  const reader=new FileReaderSync(), parts=Object.create(null);
  const images = new Map(), references = new Map();
  const mime = new Map(Object.entries({
    jpg:'jpeg', jpeg:'jpeg', png:'png', webp:'webp', gif:'gif', bmp:'bmp',
    tiff:'tiff', tif:'tiff', svg:'svg+xml', avif:'avif',
  }));
  const MB=1024*1024;
  let total=0;
  function read([,start,size,length,method]) {
    if (length>24*MB || size>24*MB) throw Error('Large thumbnail part');
    const packed=new Uint8Array(reader.readAsArrayBuffer(file.slice(start,start+size)));
    if (packed.length!==size) throw Error('Incomplete thumbnail part');
    const data=method===8 ? inflateSync(packed,{out:new Uint8Array(length+1)}) : packed;
    if (data.length!==length) throw Error('Invalid thumbnail part');
    return data;
  }
  for (const range of ranges) {
    const [name,start,size,length,method]=range;
    if (![start,size,length].every(n=>Number.isSafeInteger(n) && n>=0) ||
        start+size>file.size || !(method===8 || method===0 && size===length))
      throw Error('Invalid thumbnail range');
    if (clipPart.test(name)) {
      references.set(name,'blob:poster-only');
      continue;
    }
    const type=mime.get(name.split('.').pop().toLowerCase());
    if (type) {
      const key='blob:eliune-thumbnail/'+images.size;
      references.set(name,key);
      images.set(key,{range,type:'image/'+type});
      continue;
    }
    // Preserve slide XML, relationships, themes, chart data, and metafiles.
    // Binary attachments, VBA, embedded fonts and document properties are
    // neither needed nor opened in the static renderer.
    if (!/\.(?:xml|rels|vml|emf|wmf|pic|pct|pict)$/i.test(name)) continue;
    if ((total+=length)>32*MB) throw Error('Large thumbnail metadata');
    parts[name]=read(range);
  }
  const raw=zipSync(parts,{level:0});
  const pool={
    load:key=>key,
    read(key) {
      const record=images.get(key);
      if (!record) return;
      const {type,range}=record, [,start,size,,method]=range;
      return method===0 ? file.slice(start,start+size,type) : new Blob([read(range)],{type});
    },
  };
  raw.eliuneMedia=urls=>{
    pool.attached=true;
    for (const [name,key] of references) urls.set(name,key);
  };
  return {raw,pool};
}

// In a dedicated worker Web-PPT uses its built-in XML reader. Only a page
// requested by the scheduler is parsed. Sending the File (not its bytes)
// avoids an additional structured clone of the main thread's ArrayBuffer.
async function openThumbnailSource(file,count,ranges) {
  if (!self.createImageBitmap || !self.OffscreenCanvas || !self.FileReaderSync ||
      !OffscreenCanvas.prototype.convertToBlob) throw Error('No background canvas');
  const sparse = ranges && sparseThumbnailSource(file,ranges);
  const raw = sparse?.raw ?? new Uint8Array(await file.arrayBuffer());
  validateZipArchive(raw);
  await Promise.all([prepareAdvancedRendering(raw),prepareModernCharts(raw)]);
  const pool = sparse?.pool ?? mediaPool(raw,file), seed = raw.eliuneMedia;
  raw.eliuneMedia = (urls,entries)=>{
    seed?.(urls,entries);
    // A still preview needs the poster alone. Do not even inflate clips in
    // the ZIP, including small ones that the playback pool handles eagerly.
    for (const [path] of entries) {
      if (clipPart.test(path)) urls.set(path,'blob:poster-only');
    }
  };
  const pres = await parse(raw,{lazy:true,embeddedFonts:'source'});
  if (pres.source!=='pptx' || pres.slides.length!==count || sparse && !pool.attached)
    throw Error('Invalid thumbnail source');
  // renderSlideToSvg resolves relative links via indexOf. Avoid materializing
  // all the slides before a random-access page in the secondary parser.
  const posters = new Map(), ready = new WeakMap();
  Object.defineProperty(pres.slides,'indexOf',{value:slide=>ready.get(slide) ?? -1});
  pres.embeddedFonts = [];
  return async (id,job)=>{
    const slide = pres.slides[id-1];
    if (!ready.has(slide)) {
      localAssets(slide);
      ready.set(slide,id-1);
    }
    return thumbnail(pres,slide,previewHidden(slide),posters,job,pool);
  };
}

if (inThumbnailWorker) {
  let build, current;
  self.onmessage = async ({data})=>{
    if (data.file) {
      try {
        build = await openThumbnailSource(data.file,data.count,data.ranges);
        self.postMessage({ready:true});
      } catch { self.postMessage({failed:true}); }
      return;
    }
    if (data.cancel) {
      if (current?.seq===data.cancel) {
        current.cancelled=true;
        current.task?.cancel();
      }
      return;
    }
    const {id,seq} = data;
    current = {seq};
    try {
      const svg = await build(id,current);
      self.postMessage({seq,svg:current.cancelled ? null : svg});
    } catch { self.postMessage({seq}); }
    current=null;
  };
}

function backgroundThumbnails(file,count,pool) {
  const budget = (globalThis.navigator?.deviceMemory<=4 ? 32 : 64)*1024*1024;
  if (count<10 || typeof Worker==='undefined' ||
      typeof OffscreenCanvas==='undefined' || typeof createImageBitmap!=='function') return;
  let ranges=file.size>=8*1024*1024 ? pool.thumbnailRanges() : null;
  if (file.size>budget && !ranges) return;
  let worker, active, timer, ready=false, sequence=0, restarts=1, disabled=false;
  const queue=[], localOnly=new Set();

  // undefined asks the caller to use the local renderer. null drops the
  // request entirely. All clients of a single slide share one worker task.
  function complete(work,svg) {
    if (!work) return;
    for (const client of work.clients) {
      if (client.task && client.job.task===client.task) client.job.task=null;
      client.resolve(client.job?.cancelled ? null : svg);
    }
    work.clients.clear();
  }
  function stop(closing=false) {
    clearTimeout(timer);
    if (worker) {
      worker.onmessage=worker.onerror=worker.onmessageerror=null;
      worker.terminate();
      worker=null;
    }
    // A transient crash may recover on a later page. Don't automatically
    // repeat a failed startup or re-submit the slide that stalled the worker.
    disabled=closing || !ready || restarts--<=0;
    ready=false;
    if (active?.clients.size) localOnly.add(active.id);
    complete(active,closing ? null : undefined);
    active=null;
    for (const work of queue.splice(0)) complete(work,closing ? null : undefined);
  }
  function send(message,timeout) {
    clearTimeout(timer);
    const target=worker;
    timer=setTimeout(()=>{ if (worker===target) stop(); },timeout);
    try { target.postMessage(message); }
    catch { stop(); }
  }
  function pump() {
    if (!worker || !ready || active) return;
    while (queue.length) {
      const next=queue.shift();
      if (!next.clients.size) continue;
      if (localOnly.has(next.id)) { complete(next); continue; }
      active=next;
      send({id:next.id,seq:next.seq},1800);
      return;
    }
  }
  function start() {
    try { worker = new Worker(import.meta.url,{type:'module',name:thumbnailWorkerName}); }
    catch { disabled=true; return; }
    const target=worker;
    target.onmessage = ({data})=>{
      if (target!==worker) return;
      if (!data || data.failed) return stop();
      if (!ready && data.ready) ready=true;
      else if (active && data.seq===active.seq) {
        if (active.clients.size && !data.svg) localOnly.add(active.id);
        complete(active,data.svg || undefined);
        active=null;
      } else return; // Ignore stale acknowledgements without disturbing the deadline.
      clearTimeout(timer);
      pump();
    };
    target.onerror=target.onmessageerror=event=>{
      event?.preventDefault?.();
      if (target===worker) stop();
    };
    send({file,count,ranges},3000);
  }
  // Avoid a second parser until a large document actually needs a poster.
  if (!ranges) start();
  return {
    get enabled(){ return !disabled; },
    close(){ stop(true); file=ranges=null; },
    request(id,job) {
      return new Promise(resolve=>{
        if (job?.cancelled) return resolve(null);
        if (disabled || localOnly.has(id)) return resolve();
        if (!worker) start();
        if (!worker) return resolve();
        let work=active?.id===id && active.clients.size ? active : queue.find(w=>w.id===id);
        if (!work) {
          if (queue.length>=2) complete(queue.shift(),null);
          work={id,seq:++sequence,clients:new Set()};
          queue.push(work);
        }
        const client={job,resolve};
        work.clients.add(client);
        if (job) job.task=client.task={cancel() {
          if (!work.clients.delete(client)) return;
          job.cancelled=true;
          if (job.task===client.task) job.task=null;
          resolve(null);
          if (work.clients.size) return;
          // Give the decoder a short grace period to acknowledge cancellation.
          // A stalled decoder must never block the next target indefinitely.
          if (work===active) send({cancel:work.seq},320);
          else {
            const i=queue.indexOf(work);
            if (i>=0) queue.splice(i,1);
          }
        }};
        pump();
      });
    },
  };
}

// This cheap test never forces a slide body to be parsed while scrubbing.
// Unknown binary slides and potentially interactive OOXML always go live.
function needsPlayback(item) {
  return !item?.xml || !!item.transition ||
    /<(?:[\w.-]+:)?(?:timing|transition|audio|video|media|audioFile|videoFile|quickTimeFile|wavAudioFile|audioCd|snd|sndAc|hlinkClick|hlinkHover|hlinkMouseOver|control|oleObj)\b|\baction\s*=/i.test(item.xml);
}

export async function openDeck(file, notesOnly = false, buffer = null) {
  if (file.size > 256*1024*1024) throw Error('请将文稿压缩至 256 MB 以内');
  let raw = buffer || new Uint8Array(await file.arrayBuffer());
  buffer=null;
  if (raw.byteLength!==file.size) throw Error('文件不完整');
  let info=null, index;
  if (raw[0]===80 && raw[1]===75) {
    index={reader:mediaPool.validate(raw)};
    info=await inspectForPreview(raw,index);
    // A PDF companion supplies its own rendering. Do not require the native
    // drawing engine to support every shape just to extract speaker notes.
    if (notesOnly) return {
      pages: info.slides.map(({hidden, note}) => ({hidden, note})),
      destroy() {},
    };
  }
  let pool=mediaPool(raw,file,index?.reader,index?.parts);
  index=null;
  if (pool.compact) raw=pool.compact;
  let pres;
  try {
    async function decode(data) {
      const hints=data.eliuneFeatures;
      await Promise.all([hints?.advanced!==false && prepareAdvancedRendering(data),
        hints?.modern!==false && prepareModernCharts(data)]);
      return parse(data);
    }
    try {
      pres=await decode(raw);
      if (pool.compact && (!pool.attached || pres.slides.length!==info.slides.length))
        throw Error('文稿无法关联本地媒体');
    } catch (error) {
      if (!pool.compact) throw error;
      // A renderer may require the original binary parts for an unfamiliar
      // shape. Retry just once with the untouched File before giving up.
      pres?.dispose?.();
      pres=null;
      pool.dispose();
      raw=new Uint8Array(await file.arrayBuffer());
      if (raw.length!==file.size) throw Error('文件不完整');
      validateZipArchive(raw);
      pool=mediaPool(raw,file);
      pres=await decode(raw);
    }
    const ratio = pres.width/pres.height;
    if (!pres.slides.length || !Number.isFinite(ratio) || ratio<0.1 || ratio>10 ||
        (info && info.slides.length!==pres.slides.length)) throw Error('幻灯片页序或尺寸异常');
    const {pages, stats, warnings} = indexDeck(pres, info, {localAssets, bindShapeTriggers});
    const posters = new Map(), templates = slideTemplates(pres);
    const timings = info?.slides.map(needsPlayback);
    // Only interactive sequences keep XML via the trigger handler.
    if (info) for (const slide of info.slides) slide.xml=null;
    const background = info && backgroundThumbnails(file,pages.length,pool);
    let closed=false;
    return {
      kind:pres.source, numPages:pages.length, pages, stats, warnings,
      timed:id=>timings?.[id-1] ?? true,
      get background(){ return !!background?.enabled; },
      async draw(id,width,job) {
        if (closed || job?.cancelled) return null;
        if (width<=640 && background?.enabled) {
          const svg=await background.request(id,job);
          if (closed || job?.cancelled || svg===null) return null;
          if (svg) {
            try {
              const image=await rasterSvg(pres,width,svg,job);
              return closed ? null : image;
            } catch { /* Retry using the browser's native DOM parser. */ }
          }
          // Wait one event-loop turn before doing heavier work on the UI
          // thread. A new navigation can cancel this fallback altogether.
          await new Promise(resolve=>setTimeout(resolve,0));
        }
        if (closed || job?.cancelled) return null;
        const image=await raster(pres,pres.slides[id-1],width,posters,job,pool);
        return closed ? null : image;
      },
      warm:templates.warm, isWarm:templates.isWarm,
      player:hooks=>new Playback(pres,hooks,pool,templates),
      save:info && /\.pptx$/i.test(file.name) ? async notes=>{
        if (closed) throw new DOMException('Closed','AbortError');
        // A compact rendering package omits media. Export only from the
        // complete original File, never from the rendering model.
        const source=pool.compact ? new Uint8Array(await file.arrayBuffer()) : raw;
        if (closed) throw new DOMException('Closed','AbortError');
        if (source.byteLength!==file.size) throw Error('文件不完整');
        return saveNotes(source,notes);
      } : null,
      async destroy() {
        if (closed) return;
        closed=true;
        background?.close();
        for (const poster of posters.values()) poster.abort?.();
        templates.clear(); posters.clear(); pool.dispose(); pres.dispose?.();
        raw=file=info=null;
      },
    };
  } catch(e) { pool.dispose(); pres?.dispose?.(); throw e; }
}
