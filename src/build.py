from pathlib import Path
import sys,re,json,base64,shutil,subprocess
root=Path(__file__).resolve().parent
dep=Path(sys.argv[1]).resolve() if len(sys.argv)>1 else root/'node_modules'
def b64(p):return base64.b64encode(p.read_bytes()).decode()
def uri(p):return 'data:image/svg+xml;base64,'+b64(p)
def js(s):return '<script>'+s.replace('</script','<\\/script')+'\n</script>'
def define(var,x):return 'const '+var+'='+json.dumps(x,ensure_ascii=False,separators=(',',':'))+';\n'
def build_pdf_worker(pd,assets):
    # Modify only the emitted copy. If the upstream adapter changes, leave
    # its decoder untouched until the corresponding tests are reviewed.
    worker=(pd/'legacy/build/pdf.worker.min.mjs').read_text()
    hook='async#ue(e,t){const r=await this.image.getTransferableImage();'
    start='async createImageData(e=!1,t=!1){const r=this.drawWidth,a=this.drawHeight,'
    if (json.loads((pd/'package.json').read_text())['version']=='5.4.624'
            and worker.count(hook)==1 and worker.count(start)==1):
        worker=worker.replace(start,start[:-1]+';if(t&&!e&&r*a>12000000){const b=await eliuneJpegBitmap(this,r,a,true);if(b)return{data:null,width:b.width,height:b.height,bitmap:b,interpolate:this.interpolate}}const ')
        worker=worker.replace(hook,hook[:-1]+'||await eliuneJpegBitmap(this,e,t);')
        worker+='\n'+(root/'pdf-jpeg.js').read_text()
    else:
        print('PDF worker changed. Using the original image decoder.')
    (assets/'pdf.worker.js').write_text(worker)
    shutil.copyfile(pd/'legacy/build/pdf.min.mjs',assets/'pdf.js')
def build():
    html=(root/'index.html').read_text()
    app=(root/'main.js').read_text()
    pd=dep/'pdfjs-dist'
    kd=dep/'katex/dist'
    files=[f for k in ['cmaps','standard_fonts','wasm'] for f in (pd/k).iterdir() if f.is_file() and 'LICENSE' not in f.name]
    fonts={f.name:b64(f) for f in files}
    css=re.sub(r'src:url\(fonts/(.+?\.woff2)\)[^}]*',lambda m:'src:url(data:font/woff2;base64,'+b64(kd/'fonts'/m[1])+') format("woff2")',(kd/'katex.min.css').read_text())
    syms={}
    for name in sorted(set(re.findall(r"""['"]([a-z][a-z0-9-]*)['"]""",app+html))):
        path=dep/'lucide-static/icons'/(name+'.svg')
        if path.exists():syms[name]=re.search(r'<svg[^>]*>([\s\S]*?)</svg>',path.read_text())[1].strip()
    print('Icons:',len(syms))
    light=''.join(js((dep/x).read_text()) for x in ['marked/lib/marked.umd.js','dompurify/dist/purify.min.js'])
    scripts=light+js((kd/'katex.min.js').read_text())
    cr='\n\n'.join(str(f.relative_to(dep))+'\n'+f.read_text(errors='replace') for f in [dep/'marked/LICENSE.md',dep/'dompurify/LICENSE',dep/'lucide-static/LICENSE',kd.parent/'LICENSE',pd/'LICENSE',dep/'@web-ppt/core/LICENSE',dep/'@web-ppt/viewer-core/LICENSE',dep/'fflate/LICENSE',dep/'@embedpdf/pdfium/LICENSE',dep/'@embedpdf/pdfium/LICENSE.pdfium',*pd.glob('*/LICENSE*')])
    orpheus=json.loads((root/'orpheus/slides.json').read_text())
    prior_notes=json.loads((root/'orpheus/notes-026.json').read_text())
    notes_028=json.loads((root/'orpheus/notes-028.json').read_text())
    previous=json.loads((root/'sample/slides.json').read_text())
    data=define('credits',cr)+define('icons',syms)+define('sample',orpheus)+define('legacySample',previous)+define('previousOrpheusNotes',prior_notes)
    data+=define('orpheusNotes028',notes_028)
    samples=[root/'orpheus'/f'{i}.svg' for i in range(1,len(orpheus)+1)]
    legacy=[root/'sample'/f'{i}.svg' for i in range(1,len(previous)+1)]
    dist=root.parent/'docs'
    dist.mkdir(exist_ok=True)
    symbol=(root/'mark.svg').read_text().replace('role="img" aria-label="Eliune"','aria-hidden="true"')
    html=html.replace('@@SYMBOL@@',symbol).replace('@@WORDMARK@@',(root/'wordmark.svg').read_text())
    html=html.replace('@@ICON@@',uri(root/'favicon.svg')).replace('@@STYLE@@',(root/'ui.css').read_text())
    assets=dist/'engine'
    assets.mkdir(exist_ok=True)
    power=assets/'powerpoint.js'
    options = dict(entryPoints=[str(root/'powerpoint.js')],bundle=True,minify=True,target='es2022',
                   format='esm',outfile=str(power),nodePaths=[str(dep)])
    subprocess.run(['node',str(root/'pack-ppt.cjs'),
                    str(dep/'esbuild'),json.dumps(options)],check=True)
    build_pdf_worker(pd,assets)
    native=assets/'pdf-native.js'
    subprocess.run(['node',str(root/'pack-native.cjs'),str(dep),str(root/'pdf-native.js'),str(native)],check=True)
    offline=data+define('nativeModule',native.read_text().replace('</script','<\\/script'))+define('pptModule',b64(power))+define('sampleImages',list(map(uri,samples)))+define('legacyImages',list(map(uri,legacy)))+define('pdfModules',[b64(assets/'pdf.js'),b64(assets/'pdf.worker.js')])+define('fontData',fonts)
    portable=html.replace('@@KATEXCSS@@',css).replace('@@SCRIPTS@@',scripts+js(offline)+js(app))
    (dist/'Eliune.html').write_text(portable)
    for f in files:shutil.copyfile(f,assets/f.name)
    for f in legacy:shutil.copyfile(f,assets/f.name)
    for f in samples[1:]:shutil.copyfile(f,assets/('orpheus-mist-'+f.name))
    online=data+define('sampleImages',[uri(samples[0])]+['./engine/orpheus-mist-'+f.name for f in samples[1:]])+define('legacyImages',['./engine/'+f.name for f in legacy])+'const pdfModules=null, fontData=null, pptModule=null, nativeModule=null;'
    (assets/'formula.css').write_text(css)
    shutil.copyfile(kd/'katex.min.js',assets/'formula.js')
    shell=html.replace("img-src data:", "img-src 'self' data:").replace('@@KATEXCSS@@','').replace("script-src 'unsafe-inline'", "script-src 'self' 'unsafe-inline'").replace("style-src 'unsafe-inline'", "style-src 'self' 'unsafe-inline'").replace("worker-src blob:", "worker-src 'self' blob:")
    out=shell.replace('@@SCRIPTS@@',light+js(online)+js(app))
    (dist/'index.html').write_text(out)
    print('initial/portable',len(out.encode()),len(portable.encode()))
if __name__=='__main__':build()
