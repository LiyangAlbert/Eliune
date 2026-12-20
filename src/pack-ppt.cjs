// The pinned renderer has an existing-asset URL map, but no public callback
// to fill it from a File. Connect that map to the checked ZipReader entries.
// Leave the upstream parser, ZIP validation and all installed files intact.
// When upgrading Web-PPT, verify this adapter with the media regression tests.
const fs = require('node:fs/promises');
const [builder, options] = process.argv.slice(2);
const media = {
  name:'eliune-zip-media',
  setup(build) {
    build.onLoad({filter:/[\\/]@web-ppt[\\/]core[\\/]dist[\\/]parser-[^/]+\.js$/},async ({path})=>{
      const src = await fs.readFile(path,'utf8');
      const anchor = 'this.files=e?o.unzip():nl(o)';
      if (src.split(anchor).length!==2 || !src.includes('this.existingAssetUrls'))
        throw Error('Check the Web-PPT 0.8.0 media adapter before upgrading.');
      return {contents:src.replace(anchor,
        'if(t.eliuneMedia && o.entries instanceof Map)t.eliuneMedia(this.existingAssetUrls,o.entries);'+anchor),loader:'js'};
    });
  }
};
require(builder).build({...JSON.parse(options),plugins:[media]}).catch(()=>{process.exitCode=1;});
