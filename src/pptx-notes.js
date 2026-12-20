// Notes and the slide sequence live in separate OOXML parts. Work on their
// relationships, never on numeric filename order or on a rendered slide.
import { unzipSync, zipSync, strToU8 } from "fflate";

const PRES = 'ppt/presentation.xml';
const TYPES = '[Content_Types].xml';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DRAW = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const STRICT = 'http://purl.oclc.org/ooxml/';
const MB = 1024 * 1024;
const relsFile = part => part.replace(/([^/]+)$/, '_rels/$1.rels');
const elements = (node, tag) => Array.from(node?.getElementsByTagNameNS('*', tag) || []);
const one = (node, tag) => node?.getElementsByTagNameNS('*', tag)[0];
const children = node => Array.from(node?.childNodes || []).filter(item => item.nodeType === 1);
const attr = (node, name) => node?.getAttribute(name) || '';
const attrNS = (node, name) => Array.from(node?.attributes || []).find(a => a.localName === name && a.namespaceURI)?.value;
const falseValue = v => /^(0|off|false)$/i.test(v);
const utf8 = new TextDecoder();

function parse(source) {
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(source)) throw Error('此演示文稿包含不支持的 XML 声明。');
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (!doc.documentElement || one(doc, 'parsererror')) throw Error('无法读取演示文稿的 XML 内容。');
  return doc;
}
function decode(bytes) {
  if (!bytes) throw Error('演示文稿缺少必要的内容。');
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return utf8.decode(bytes);
}
function targetPath(from, target) {
  const parts = target.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const item of target.split('/')) {
    if (!item || item === '.') continue;
    if (item === '..') {
      if (!parts.length) return '';
      parts.pop();
    } else parts.push(item);
  }
  return parts.join('/');
}
function relatives(from, to) {
  const a = from.split('/').slice(0, -1), b = to.split('/');
  while (a.length && a[0] === b[0]) { a.shift(); b.shift(); }
  return '../'.repeat(a.length) + b.join('/');
}
function openPackage(bytes, writing = false, index) {
  let total = 0, xmlSize = 0;
  const names = new Set();
  function filter({name, originalSize, size, compression}) {
    // Bound even skipped parts before handing this package to a renderer. On
    // read, inflate only metadata, slides and notes, never images or video.
    const length = compression ? originalSize : size;
    if (!Number.isSafeInteger(length) || length < 0 || length > 256 * MB ||
        (total += length) > 512 * MB || names.size >= 24000 ||
        (/\.(?:xml|rels)$/i.test(name) && (length > 16 * MB || (xmlSize += length) > 96 * MB))) {
      throw Error('文稿解压后过大，请拆分课件或压缩媒体文件。');
    }
    if (names.has(name) || /(^|\/)\.\.(\/|$)|^\/|\\|\0/.test(name)) throw Error('文稿目录异常。');
    names.add(name);
    return writing || name === PRES || name === relsFile(PRES) ||
      /^ppt\/(slides|notesSlides)\/(?:_rels\/)?[^/]+\.xml(?:\.rels)?$/i.test(name);
  }
  // Reuse the checked directory and the inflated slide parts when building
  // the smaller renderer package. Write-back always reads the original ZIP.
  const files=index ? index.reader.unzip(filter) : unzipSync(bytes,{filter});
  if (index) index.parts=files;
  const presentation = parse(decode(files[PRES]));
  const p = presentation.documentElement.namespaceURI;
  const strict = p === STRICT+'presentationml/main';
  if ((!strict && p !== 'http://schemas.openxmlformats.org/presentationml/2006/main') ||
      presentation.documentElement.localName !== 'presentation')
    throw Error('无法识别此 PowerPoint 文稿。');
  const r = strict ? STRICT+'officeDocument/relationships' : DOC;
  const a = strict ? STRICT+'drawingml/main' : DRAW;
  const rels = part => {
    const raw = files[relsFile(part)];
    const xml = parse(raw ? decode(raw) : '<Relationships xmlns="'+PKG+'"/>');
    const entries = children(xml.documentElement).map(el => {
      const external = attr(el, 'TargetMode').toLowerCase() === 'external';
      const target = attr(el, 'Target');
      return {
        id: attr(el, 'Id'), type: attr(el, 'Type').split('/').pop(), external,
        target: external ? target : targetPath(part, target)
      };
    });
    return {xml, entries};
  };
  const list = rels(PRES).entries;
  const map = new Map(list.filter(e => e.type === 'slide' && !e.external).map(e => [e.id, e.target]));
  const order = children(one(presentation, 'sldIdLst')).filter(el => el.localName === 'sldId').map(el => {
    const path = map.get(attrNS(el, 'id'));
    if (!path || !files[path] || !/^ppt\/slides\/[^/]+\.xml$/i.test(path)) throw Error('演示文稿缺少对应的幻灯片。');
    return path;
  });
  if (!order.length) throw Error('文稿中没有可读取的幻灯片。');
  return {p, a, r, presentation, files, names, order, list, rels};
}

function paragraphText(node) {
  return elements(node, 'p').map(para => children(para).map(el => {
    if (el.localName === 'br') return '\n';
    return elements(el, 't').map(t => t.textContent).join('');
  }).join('')).join('\n');
}
const phType = shape => attr(one(shape, 'ph'), 'type');
function noteShape(doc) {
  const shapes = elements(doc, 'sp');
  return shapes.find(x => phType(x) === 'body') ||
    shapes.find(x => !phType(x) && one(x, 'txBody'));
}
function readNote(body) {
  return paragraphText(one(body, 'txBody'));
}
function transitionOf(doc) {
  const t = one(doc, 'transition');
  if (!t) return null;
  const effect = children(t).find(x => !['sndAc','extLst'].includes(x.localName));
  const speed = attr(t, 'spd');
  const duration = attrNS(t, 'dur') || attr(t, 'dur');
  const advance = attr(t, 'advTm');
  return {
    type: effect?.localName || 'cut',
    dir: attr(effect, 'dir') || 'l',
    duration: duration && Number.isFinite(+duration) ? Math.max(0,+duration) :
      (speed === 'slow' ? 1000 : speed === 'med' ? 650 : 400),
    advance: advance && Number.isFinite(+advance) ? Math.max(0,+advance) : null,
    click: !falseValue(attr(t,'advClick')),
  };
}

// The renderer parses the original slide separately. For a large, ordinary
// drawing, avoid constructing a second DOM for all its connectors, colors
// and coordinates just to build the text index. Keep the root, shapes,
// placeholders, paragraph and run markup, and all timing/extension markup.
// This projection only elides bounded, well-formed drawing subtrees using
// the two namespaces on the slide root. Anything outside this small grammar
// is passed through unchanged to the full XML parser, including declarations,
// alternate prefixes, entities in attributes, and unexpected nesting.
function metadataXML(xml) {
  if (xml.length<8192 || /<!|\]\]>|[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/.test(xml)) return xml;
  const root=/^(?:<\?xml[^<>]*\?>)?[ \r\t\n]*<p:sld[ \r\t\n][^<>]*>/.exec(xml)?.[0];
  if (!root || root.indexOf("'",root.indexOf('<p:sld'))!==-1 ||
      !root.includes(' xmlns:a="'+DRAW+'"') ||
      !root.includes(' xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"')) return xml;
  // Namespace changes would make validating an elided prefix ambiguous.
  if (xml.indexOf('xmlns',root.length)!==-1 || xml.indexOf('<?',root.length)!==-1) return xml;
  const tree=xml.indexOf('<p:spTree>'), end=xml.indexOf('</p:spTree>');
  if (tree<0 || end<tree) return xml;
  const begin=/<p:(?:spPr|grpSpPr|style|cxnSp)>|<a:(?:rPr|defRPr|endParaRPr)(?=[ \r\t\n/>])/g;
  const element=/<(\/?)([ap]:[A-Za-z][A-Za-z0-9_]*)/y;
  const attribute=/[ \r\t\n]+([a-zA-Z_][a-zA-Z0-9_]*)="[^"<&]*"/y;
  const keep=/^[ap]:(?:sp|spTree|ph|cSld|p|t|br|transition|control|oleObj|animMotion|iterate|cTn|parsererror)$/;
  const opened=[], attrs=new Set(), output=[];
  let last=0, block;
  begin.lastIndex=tree;
  while ((block=begin.exec(xml)) && block.index<end) {
    let i=block.index, name;
    do {
      element.lastIndex=i;
      const tag=element.exec(xml);
      if (!tag || keep.test(tag[2])) return xml;
      name ||= tag[2];
      i=element.lastIndex;
      if (tag[1]) {
        if (opened.pop()!==tag[2]) return xml;
      } else {
        attrs.clear();
        while (xml[i]!== '>' && xml[i]!=='/') {
          attribute.lastIndex=i;
          const item=attribute.exec(xml);
          if (!item || attrs.has(item[1]) || attrs.size>=64) return xml;
          attrs.add(item[1]);
          i=attribute.lastIndex;
        }
        if (xml[i]==='/') i++;
        else opened.push(tag[2]);
      }
      if (xml[i++]!=='>' || opened.length>64) return xml;
    } while (opened.length);
    // Keep a tag boundary. Removing it outright might turn malformed
    // neighboring markup into valid XML when the two fragments meet.
    output.push(xml.slice(last,block.index),'<',name,'/>');
    last=begin.lastIndex=i;
  }
  return last ? output.join('')+xml.slice(last) : xml;
}

function slideReader(bytes, preview=false, index) {
  const {presentation, files, names, order, rels} = openPackage(bytes,false,index);
  const dim = one(presentation, 'sldSz');
  const width = +attr(dim, 'cx') / 9525, height = +attr(dim, 'cy') / 9525;
  const valid = width >= 1 && width <= 50000 && height >= 1 && height <= 50000;
  const warnings = new Set();
  if ([...names].some(n => /vbaProject\.bin$/i.test(n))) warnings.add('宏不会运行。');
  const read = path => {
    const xml = decode(files[path]), doc = parse(preview ? metadataXML(xml) : xml);
    const links = rels(path).entries;
    const notePath = links.find(e => e.type === 'notesSlide' && !e.external)?.target;
    const text = paragraphText(one(doc, 'spTree')).trim();
    const heading = elements(doc, 'sp').find(sp => ['title','ctrTitle'].includes(phType(sp)));
    const title = paragraphText(heading).trim() || attr(one(doc,'cSld'),'name') || text.split('\n')[0].slice(0,80);
    let note = '';
    if (notePath) {
      try { note = readNote(noteShape(parse(decode(files[notePath])))); }
      catch { warnings.add('有备注页无法读取，原始文件未修改。'); }
    }
    if (one(doc,'oleObj') || one(doc,'control')) warnings.add('嵌入对象或控件仅可预览。');
    if (links.some(e => e.external && e.type !== 'hyperlink')) warnings.add('外部链接资源可能无法离线显示。');
    if (links.some(e => ['audio','video','media'].includes(e.type))) warnings.add('请在放映前核对音视频和播放时序。');
    if (one(doc,'animMotion') || one(doc,'iterate') || elements(doc,'cTn').some(e => attr(e,'nodeType') === 'interactiveSeq')) {
      warnings.add('运动路径、逐字动画或触发器的效果可能有差异。');
    }
    return {path, xml, title, text, note, hidden:falseValue(attr(doc.documentElement,'show')), transition:transitionOf(doc)};
  };
  const finish = slides=>({slides, width:valid?width:1280, height:valid?height:720, warnings:[...warnings]});
  return {order,read,finish};
}
export function inspectDeck(bytes) {
  const {order,read,finish}=slideReader(bytes);
  return finish(order.map(read));
}

// Keep pointer, keyboard and progress feedback responsive on long decks.
// The synchronous reader is still used by archive checks and export tests.
export async function inspectForPreview(bytes,index) {
  let sliceStart=performance.now();
  const {order,read,finish}=slideReader(bytes,true,index);
  const slides=[];
  for (const path of order) {
    if (performance.now()-sliceStart>12) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise(r=>setTimeout(r,0));
      sliceStart=performance.now();
    }
    slides.push(read(path));
  }
  return finish(slides);
}

function editor(pkg) {
  const {files, presentation, p, a, r, rels} = pkg;
  const types = parse(decode(files[TYPES]));
  const namespace = 'xmlns:p="'+p+'" xmlns:a="'+a+'" xmlns:r="'+r+'"';
  function write(path, doc) {
    const xml = new XMLSerializer().serializeToString(doc);
    files[path] = strToU8(xml.replace(/^<\?xml[^?]*\?>/, '<?xml version="1.0" encoding="UTF-8"?>'));
  }
  function override(path, kind) {
    const root = types.documentElement;
    const item = types.createElementNS(root.namespaceURI,'Override');
    item.setAttribute('PartName', '/'+path);
    item.setAttribute('ContentType','application/vnd.openxmlformats-officedocument.presentationml.'+kind+'+xml');
    root.appendChild(item);
    write(TYPES,types);
  }
  function relate(from, to, type) {
    const {xml, entries} = rels(from);
    const used = new Set(entries.map(e => e.id));
    let i = 1;
    while (used.has('rId'+i)) i++;
    const id = 'rId'+i;
    const entry = xml.createElementNS(PKG,'Relationship');
    entry.setAttribute('Id',id);
    entry.setAttribute('Type',r+'/'+type);
    entry.setAttribute('Target',relatives(from,to));
    xml.documentElement.appendChild(entry);
    write(relsFile(from),xml);
    return id;
  }
  function unused(kind) {
    let id = 1;
    const base = 'ppt/'+kind+'s/'+kind;
    while (files[base+id+'.xml'] || files[relsFile(base+id+'.xml')]) id++;
    return base+id+'.xml';
  }
  // Minimal notes master for decks exported by applications which omit
  // the entire notes hierarchy. Use the presentation's existing theme.
  const tree = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';
  function placeholder(id,type,box='') {
    return '<p:sp><p:nvSpPr><p:cNvPr id="'+id+'" name="'+(type==='body'?'Notes':'Slide Image')+'"/>'+
      '<p:cNvSpPr/><p:nvPr><p:ph type="'+type+'" idx="'+(type==='body'?3:2)+'"/></p:nvPr></p:nvSpPr>'+
      '<p:spPr>'+box+'</p:spPr></p:sp>';
  }
  const master = pkg.list.find(e => e.type === 'notesMaster' && !e.external);
  let masterPath = master?.target;
  function ensureMaster() {
    if (masterPath) {
      if (!files[masterPath]) throw Error('备注母版缺失，请导出 Markdown 讲稿。');
      return masterPath;
    }
    masterPath = unused('notesMaster');
    const size = one(presentation,'notesSz');
    const w = +attr(size,'cx') || 6858000, h = +attr(size,'cy') || 9144000;
    const box = y => '<a:xfrm><a:off x="'+Math.round(w*.08)+'" y="'+Math.round(h*y)+'"/>'+
      '<a:ext cx="'+Math.round(w*.84)+'" cy="'+Math.round(h*.4)+'"/></a:xfrm>';
    files[masterPath] = strToU8('<p:notesMaster '+namespace+'><p:cSld><p:spTree>'+tree+
      placeholder(2,'sldImg',box(.06))+placeholder(3,'body',box(.53))+'</p:spTree></p:cSld>'+
      '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" '+
      'accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'+
      '<p:notesStyle><a:lvl1pPr><a:defRPr sz="1200"/></a:lvl1pPr></p:notesStyle></p:notesMaster>');
    const theme = pkg.list.find(e => e.type === 'theme' && !e.external)?.target ||
      Object.keys(files).find(path => /^ppt\/theme\/theme\d+\.xml$/.test(path));
    if (theme && files[theme]) relate(masterPath,theme,'theme');
    override(masterPath,'notesMaster');
    const id = relate(PRES,masterPath,'notesMaster');
    const root = presentation.documentElement;
    const list = one(root,'notesMasterIdLst') || presentation.createElementNS(p,'p:notesMasterIdLst');
    if (!list.parentNode)
      root.insertBefore(list,children(root).find(el => el.localName !== 'sldMasterIdLst') || null);
    const ref = presentation.createElementNS(p,'p:notesMasterId');
    ref.setAttributeNS(r,'r:id',id);
    list.appendChild(ref);
    write(PRES,presentation);
    return masterPath;
  }
  function setNote(path, value) {
    let part = rels(path).entries.find(e => e.type === 'notesSlide' && !e.external)?.target;
    const text = String(value).replace(/\r\n?/g,'\n').replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g,'');
    if (!part && !text) return false;
    let doc;
    if (part) {
      doc = parse(decode(files[part]));
      if (doc.documentElement.localName !== 'notes' || !/^ppt\/notesSlides\/[^/]+\.xml$/i.test(part))
        throw Error('备注页引用异常，请导出 Markdown 讲稿。');
      if (text === readNote(noteShape(doc))) return false;
    } else {
      const parent = ensureMaster();
      part = unused('notesSlide');
      doc = parse('<p:notes '+namespace+'><p:cSld><p:spTree>'+tree+
        placeholder(2,'sldImg')+placeholder(3,'body')+'</p:spTree></p:cSld>'+
        '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>');
      relate(path,part,'notesSlide');
      relate(part,parent,'notesMaster');
      relate(part,path,'slide');
      override(part,'notesSlide');
    }
    let shape = noteShape(doc);
    if (!shape) {
      const spTree = one(doc,'spTree');
      if (!spTree) throw Error('备注页结构异常，请导出 Markdown 讲稿。');
      const maxId = elements(doc,'cNvPr').reduce((max,el)=>Math.max(max,+attr(el,'id') || 0),1);
      const xml = parse('<root '+namespace+'>'+placeholder(maxId+1,'body')+'</root>');
      shape = doc.importNode(one(xml,'sp'),true);
      spTree.insertBefore(shape,children(spTree).find(el => el.localName === 'extLst') || null);
    }
    const body = doc.createElementNS(p,'p:txBody');
    body.appendChild(doc.createElementNS(a,'a:bodyPr'));
    body.appendChild(doc.createElementNS(a,'a:lstStyle'));
    for (const line of text.split('\n')) {
      const para = doc.createElementNS(a,'a:p');
      if (line) {
        const run = doc.createElementNS(a,'a:r');
        const t = doc.createElementNS(a,'a:t');
        t.appendChild(doc.createTextNode(line));
        run.appendChild(t);
        para.appendChild(run);
      }
      body.appendChild(para);
    }
    const old = one(shape,'txBody');
    if (old) shape.replaceChild(body,old);
    else shape.insertBefore(body,children(shape).find(el => el.localName === 'extLst') || null);
    write(part,doc);
    return true;
  }
  return setNote;
}

export function saveNotes(bytes, notes) {
  const pkg = openPackage(bytes,true);
  if (notes.length !== pkg.order.length) throw Error('讲稿和幻灯片页数不一致，无法写回。');
  const update = editor(pkg);
  let changed = false;
  pkg.order.forEach((path,index) => {
    if (notes[index] != null && update(path, notes[index])) changed = true;
  });
  if (!changed) return bytes;
  if ([...pkg.names].some(path => /^_xmlsignatures\//i.test(path)))
    throw Error('修改会使文档签名失效，请单独导出 Markdown 讲稿。');
  // Already-compressed assets need no second DEFLATE pass.
  for (const path of Object.keys(pkg.files))
    if (!/\.(xml|rels)$/i.test(path)) pkg.files[path] = [pkg.files[path],{ level:0 }];
  return zipSync(pkg.files,{level:4});
}
