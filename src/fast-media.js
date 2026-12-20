import { groupSteps, slideText } from '@web-ppt/core';

// @web-ppt exposes one lazy accessor per slide. Walking slides with map(),
// even just to read titles, opens every compressed picture and movie. Build
// navigation from the existing OOXML index and defer *all* media resolution
// until a renderer actually requests that page.
export function indexDeck(pres, info, {localAssets, bindShapeTriggers}) {
  const original = pres.slides;
  const ratio = pres.width / pres.height;
  const warnings = [...(info?.warnings || [])];
  const stats = {timed:0, media:0, transitions:0};
  const counts = {steps:0, animated:0, triggers:0};
  const seen = new WeakMap();
  const pending = new Set();
  const slides = new Array(original.length);
  const pages = [];
  localAssets(pres.embeddedFonts);

  // renderSlideToSvg calls slides.indexOf(slide) for relative links. A normal
  // indexOf would materialize every intervening page on a jump to the end.
  Object.defineProperty(slides, 'indexOf', {
    value(slide, from=0) {
      const i = seen.get(slide);
      if (i !== undefined && from === 0) return i;
      return Array.prototype.indexOf.call(this,slide,from);
    },
  });

  for (let i=0; i<original.length; i++) {
    const item = info?.slides[i];
    const xml = item?.xml || '';
    const hasTiming = /<(?:\w+:)?timing\b/.test(xml);
    const triggerXml = xml.includes('interactiveSeq') ? xml : undefined;
    const advance = item?.transition?.advance;
    if (advance != null) stats.timed++;
    if (item?.transition && !['cut','none'].includes(item.transition.type)) stats.transitions++;
    if (/<(?:\w+:)?(?:videoFile|audioFile|media)\b/.test(xml)) stats.media++;
    if (hasTiming) pending.add(i);
    Object.defineProperty(slides,i,{
      enumerable:true, configurable:true,
      get() {
        const slide = original[i];
        localAssets(slide);
        if (advance != null) {
          slide.transition ||= {type:'cut',durationMs:0};
          slide.transition.advanceAfterMs = advance;
        } else if (slide.transition?.advanceAfterMs != null) stats.timed++;
        if (!item?.transition && slide.transition && !['cut','none'].includes(slide.transition.type)) stats.transitions++;
        if (triggerXml) counts.triggers += bindShapeTriggers(slide,triggerXml);
        const groups = groupSteps(slide.animations);
        if (groups.length) {
          counts.animated++;
          counts.steps += groups.length;
        } else if (hasTiming) {
          const warning = '部分动画未识别，将显示静态内容。';
          if (!warnings.includes(warning)) warnings.push(warning);
        }
        pending.delete(i);
        seen.set(slide,i);
        Object.defineProperty(slides,i,{value:slide,enumerable:true});
        return slide;
      },
    });
    // Legacy binary PPT lacks a separate XML index, and is already decoded.
    const legacy = item ? null : slides[i];
    const text = item?.text ?? slideText({...legacy,notes:undefined}).trim();
    pages.push({title:item?.title || text.split('\n')[0].slice(0,80), text, loaded:true, ratio,
      hidden:item?.hidden ?? !!legacy?.hidden, note:item?.note ?? legacy?.notes ?? ''});
  }
  if (pages.every(p=>p.hidden)) pages[0].hidden=false;
  pres.slides = slides;

  // Only slides containing an animation timeline need to be decoded when
  // requesting the number of steps in the compatibility report.
  for (const key of Object.keys(counts)) {
    Object.defineProperty(stats,key,{enumerable:true, get() {
      for (const i of pending) void slides[i];
      return counts[key];
    }});
  }
  return {pages,stats,warnings};
}
