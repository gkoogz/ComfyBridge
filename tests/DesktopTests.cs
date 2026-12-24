using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

class DesktopTests {
    [STAThread] static void Main(string[] args){Bridge.ExerciseDesktop(args);}
}
partial class Bridge {
    static async Task Until(Func<Task<bool>> ready,string name){
        var limit=DateTime.UtcNow.AddSeconds(20);
        while(!await ready()){if(DateTime.UtcNow>limit)throw new Exception("Timed out: "+name);await Task.Delay(100);}
    }
    static Control TestResizeCorner(Form window){
        var grip=window.Controls.Cast<Control>().Single(c=>c.AccessibleRole==AccessibleRole.Grip);
        var start=window.Bounds;
        int x=grip.Width*2/3,y=grip.Height*2/3;
        var contact=new Point(grip.Left+x,grip.Top+y);
        if(!grip.Visible||grip.Cursor!=Cursors.SizeNWSE||grip.Right!=window.ClientSize.Width||grip.Bottom!=window.ClientSize.Height||
            !grip.Region.IsVisible(x,y)||grip.Region.IsVisible(2,2)||window.GetChildAtPoint(contact)!=grip)
            throw new Exception("Studio resize grip is obscured, misplaced or blocking adjacent controls");
        // Start inside the web view's bounds, well beyond the five-pixel frame.
        SendMessage(grip.Handle,0x201,(IntPtr)1,(IntPtr)((y<<16)|x));
        if(!window.Capture||window.Cursor!=Cursors.SizeNWSE)throw new Exception("Studio did not capture the diagonal resize");
        SendMessage(window.Handle,0x200,(IntPtr)1,(IntPtr)(((contact.Y+12)<<16)|(contact.X+16)));
        SendMessage(window.Handle,0x202,IntPtr.Zero,(IntPtr)(((contact.Y+12)<<16)|(contact.X+16)));
        if(window.Capture||window.Left!=start.Left||window.Top!=start.Top||window.Width!=start.Width+16||
            window.Height!=start.Height+12||grip.Right!=window.ClientSize.Width||grip.Bottom!=window.ClientSize.Height)
            throw new Exception("Bottom-right resize did not preserve the opposite corner");
        SendMessage(grip.Handle,0x201,(IntPtr)1,(IntPtr)((y<<16)|x));
        SendMessage(window.Handle,0x200,(IntPtr)1,IntPtr.Zero);
        SendMessage(window.Handle,0x202,IntPtr.Zero,(IntPtr)x);
        if(window.Size!=window.MinimumSize||window.Left!=start.Left||window.Top!=start.Top)
            throw new Exception("Grip did not respect the minimum Studio size");
        window.Bounds=start;
        Console.WriteLine("Bottom-right Studio grip resized both axes with the top left fixed.");
        return grip;
    }
    static void ExerciseBrowseCopy(){
        var target=Path.Combine(Data,"saved-browse.jpg");
        byte[] bytes=new byte[192*1024+13];new Random(31).NextBytes(bytes);
        var args=new System.Collections.Generic.Dictionary<string,object>{
            {"id","42"},{"format","jpg"},{"size",bytes.Length},{"offset",0},{"transfer","fixture"},
            {"data",Convert.ToBase64String(bytes,0,192*1024)}
        };
        File.WriteAllText(target,"keep this file");
        using(var copy=new BrowseCopy()){
            if(copy.Write(args,name=>null))throw new Exception("Cancelled save reported success");
            Func<string,string> pick=name=>{
                if(name!="Civitai-42.jpg")throw new Exception("Wrong Browse filename");
                return target;
            };
            copy.Write(args,pick);copy.Abort("fixture");
            if(File.ReadAllText(target)!="keep this file")throw new Exception("Aborted copy overwrote destination");
            copy.Write(args,pick);
            args["offset"]=1;
            try{copy.Write(args,pick);throw new Exception("Reordered bytes accepted");}catch(IOException){}
            if(File.ReadAllText(target)!="keep this file")throw new Exception("Bad copy overwrote destination");
            args["offset"]=0;copy.Write(args,pick);
            args["offset"]=192*1024;args["data"]=Convert.ToBase64String(bytes,192*1024,13);
            copy.Write(args,pick);
            if(!bytes.SequenceEqual(File.ReadAllBytes(target)))throw new Exception("Saved Browse bytes differ");
        }
        File.Delete(target);
        Console.WriteLine("Browse save verified cancellation, interruption, ordering and byte-for-byte replacement.");
    }
    internal static void ExerciseDesktop(string[] args){
        Application.EnableVisualStyles();
        Environment.SetEnvironmentVariable("LOCALAPPDATA",Path.Combine(Home,"fixture"));
        Data=Path.Combine(Home,"fixture","ComfyBridge");Directory.CreateDirectory(Data);
        ExerciseBrowseCopy();
        token="isolated-desktop-test";python=args[0];loopbackPort=tlsPort=0;
        File.WriteAllText(Path.Combine(Data,"server-off"),"off");
        var app=new Bridge();app.EnsureMonitor();
        app.Server(true,false);
        loopbackPort=((System.Net.IPEndPoint)server.LocalEndpoint).Port;
        tlsPort=((System.Net.IPEndPoint)tlsServer.LocalEndpoint).Port;
        app.Server(false,false);
        app.monitor.Text="ComfyBridge Desktop Test";
        app.monitor.Shown+=(s,e)=>{};
        bool inspect=args.Length>1&&args[1]=="--inspect";
        var kick=new Timer{Interval=100};
        kick.Tick+=async(s,e)=>{
            kick.Stop();
            try{
                await Until(()=>Task.FromResult(app.desktopReady&&app.desktop!=null&&app.desktop.CoreWebView2.IsSuspended),"hidden preload suspended");
                if(app.monitor.Visible||online)throw new Exception("Preload exposed the window or enabled the server");
                app.ShowMonitor();
                var openClock=System.Diagnostics.Stopwatch.StartNew();
                app.ExpandDesktop();
                await Until(async()=>app.desktop!=null&&app.desktop.CoreWebView2!=null&&await app.desktop.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('#desktopPower')")=="true","desktop startup");
                Console.WriteLine("Open Studio to editor ready: "+openClock.ElapsedMilliseconds+" ms");
                var web=app.desktop.CoreWebView2;
                await Until(()=>Task.FromResult(app.expansion==null),"expanded window geometry");
                var studioBounds=app.monitor.Bounds;
                var grip=TestResizeCorner(app.monitor);
                await web.ExecuteScriptAsync("document.querySelector('[data-window=maximize]').click()");
                await Until(()=>Task.FromResult(app.StudioMaximized&&app.monitor.Bounds==Screen.FromControl(app.monitor).WorkingArea&&app.monitor.Region==null&&app.monitor.Padding.Left==0&&!grip.Visible),"maximize to working area");
                await Until(async()=>await web.ExecuteScriptAsync("document.querySelector('[data-window=maximize]').title==='Restore Down'")=="true","restore icon");
                await web.ExecuteScriptAsync(@"(()=>{const fixture=document.createElement('div');fixture.id='result';
                    fixture.innerHTML='<div class=asset id=peekFixture><img class=original style=""width:100px;height:100px""></div>';
                    fixture.style.cssText='position:fixed;left:400px;top:200px;z-index:9999;width:100px;height:100px';
                    fixture.querySelector('img').src=document.createElement('canvas').toDataURL();document.querySelector('#main').prepend(fixture);
                    })()");
                await Until(async()=>await web.ExecuteScriptAsync("!!document.querySelector('#peekFixture img')?.naturalWidth")=="true","hold fixture");
                var mouse=await web.ExecuteScriptAsync(@"(()=>{const r=document.querySelector('#peekFixture img').getBoundingClientRect();
                    return {type:'mousePressed',button:'left',buttons:1,clickCount:1,x:r.left+30,y:r.top+30};})()");
                await web.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",mouse);
                await Until(()=>Task.FromResult(app.beforeFullscreen.HasValue&&app.monitor.Bounds==Screen.FromControl(app.monitor).Bounds),"hold to view full screen");
                await web.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent","{\"type\":\"mouseReleased\",\"button\":\"left\",\"buttons\":0,\"clickCount\":1,\"x\":190,\"y\":230}");
                await Until(()=>Task.FromResult(!app.beforeFullscreen.HasValue&&app.StudioMaximized&&app.monitor.Bounds==Screen.FromControl(app.monitor).WorkingArea),"release back to maximized");
                await web.ExecuteScriptAsync("document.querySelector('#peekFixture').parentElement.remove();document.querySelector('[data-window=maximize]').click()");
                await Until(()=>Task.FromResult(!app.StudioMaximized&&app.monitor.Bounds==studioBounds&&app.monitor.Padding.Left>0&&grip.Visible),"restore after maximize");
                Console.WriteLine("Maximize, hold for full screen, mouse release and restore passed.");
                Console.WriteLine("Windows WebView2 prefers reduced motion: "+await web.ExecuteScriptAsync("matchMedia('(prefers-reduced-motion: reduce)').matches"));
                await web.CallDevToolsProtocolMethodAsync("Emulation.setEmulatedMedia","{\"features\":[{\"name\":\"prefers-reduced-motion\",\"value\":\"reduce\"}]}");
                await web.ExecuteScriptAsync(@"window.bounceCheck=null;(async()=>{
                    const original=jobs,queue=document.querySelector('#queueList');
                    try{
                        jobs=[{id:'waiting',kind:'image',batch:'batch',status:'pending',created:100}];
                        renderQueue(queue);
                        const dots=[...queue.querySelectorAll('.queueRows .waitingDots i')];
                        if(dots.length!==3)throw Error('Expected three waiting dots');
                        dots[0].scrollIntoView({block:'nearest'});
                        const positions=dots.map(()=>new Set());
                        for(let frame=0;frame<16;frame++){
                            await new Promise(resolve=>setTimeout(resolve,55));
                            dots.forEach((dot,i)=>positions[i].add(getComputedStyle(dot).transform));
                        }
                        window.bounceCheck=positions.every(values=>values.size>1);
                    }catch(e){window.bounceCheck=e.message;}
                    finally{jobs=original;updateBridgeActivity();document.querySelector('#desktopBridge').scrollTop=0;}
                })()");
                await Until(async()=>await web.ExecuteScriptAsync("window.bounceCheck!==null")=="true","waiting dots animation");
                var bounced=await web.ExecuteScriptAsync("window.bounceCheck");
                if(bounced!="true")throw new Exception("Desktop queue dots failed to animate with reduced motion: "+bounced);
                Console.WriteLine("All three waiting dots moved in WebView2 with reduced motion enabled.");
                await web.ExecuteScriptAsync(@"window.waveCheck=null;(async()=>{
                    const group=document.createElement('section');
                    group.className='civitaiBrowse';
                    group.style.cssText='position:absolute;top:80px;left:0;width:300px';
                    group.innerHTML='<div class=""metadataLoading""><canvas class=""browseFluid""></canvas><canvas class=""browseFlung""></canvas></div>';
                    const scroll=document.querySelector('#workspace');
                    scroll.append(group);
                    const loader=BrowseLoader.metadata(group.firstElementChild,scroll);
                    const canvas=group.querySelector('canvas');
                    try{
                        await new Promise(resolve=>setTimeout(resolve,200));
                        const before=canvas.toDataURL();
                        await new Promise(resolve=>setTimeout(resolve,250));
                        window.waveCheck=canvas.toDataURL()!==before;
                    }finally{loader.dispose();group.remove();}
                })();");
                await Until(async()=>await web.ExecuteScriptAsync("window.waveCheck!==null")=="true","desktop loading wave result");
                if(await web.ExecuteScriptAsync("window.waveCheck")!="true")throw new Exception("The desktop loading wave was static with Windows motion disabled.");
                await web.CallDevToolsProtocolMethodAsync("Emulation.setEmulatedMedia","{\"features\":[]}");
                Console.WriteLine("Desktop loading wave animated with reduced motion enabled.");
                await web.ExecuteScriptAsync("CivitaiBrowser.open({id:'desktop-fixture',type:'image',width:320,height:480,credit:'Fixture',tags:[],resources:[],reactions:[],stats:{},path:'',prompt:'A vase'},[]);document.querySelector('.desktopImageFullscreen').click()");
                await Until(()=>Task.FromResult(app.beforeFullscreen.HasValue&&app.monitor.Bounds==Screen.FromControl(app.monitor).Bounds&&app.monitor.Region==null&&!grip.Visible),"monitor fullscreen without frame");
                await web.ExecuteScriptAsync("document.querySelector('.desktopFullscreenExit').click()");
                await Until(()=>Task.FromResult(!app.beforeFullscreen.HasValue&&app.monitor.Bounds==studioBounds&&grip.Visible),"studio window restored after fullscreen");
                await web.ExecuteScriptAsync("document.querySelector('.civitaiClose').click()");
                await Until(async()=>await web.ExecuteScriptAsync("document.querySelector('#desktopChatModel').options.length===2")=="true","installed local chat models");
                if(app.chatModels.Items.Count!=2)throw new Exception("Compact panel chat models missing");
                await web.ExecuteScriptAsync("document.querySelector('#desktopChatModel').value='fixture-two.gguf';document.querySelector('#desktopChatModel').dispatchEvent(new Event('change'));");
                await Until(async()=>Convert.ToString((await ChatControl("models",""))["selected"])=="fixture-two.gguf","chat model selection persisted");
                if(await web.ExecuteScriptAsync("document.querySelector('#desktopServerState').textContent.includes('off')")!="true")throw new Exception("Server off UI missing");
                await web.ExecuteScriptAsync("heartbeat=async()=>{};document.querySelector('#desktopPower').click();");
                await Until(async()=>online&&await web.ExecuteScriptAsync("document.querySelector('#desktopPower').getAttribute('aria-pressed')==='true'")=="true","power on");
                await web.ExecuteScriptAsync("window.powerCheck=null;api('ping').then(()=>window.powerCheck=true,e=>window.powerCheck=e.message);");
                await Until(async()=>await web.ExecuteScriptAsync("window.powerCheck!==null")=="true","power on listener");
                if(await web.ExecuteScriptAsync("window.powerCheck")!="true"||PhoneCount()!=0)throw new Exception("Desktop power or identity failed");
                await web.ExecuteScriptAsync(@"window.sourceTest=null;(async()=>{try{
                    const meta=await api('studio/provenance/11111111-1111-4111-8111-111111111111');
                    if(meta.settings.positive!=='Fixture prompt')throw Error('Metadata RPC failed');
                    const r=await fetch('/source/11111111-1111-4111-8111-111111111111/upload');
                    if(!r.ok)throw Error('Source fetch failed');const blob=await r.blob();const url=URL.createObjectURL(blob);
                    const image=new Image();image.src=url;await image.decode();URL.revokeObjectURL(url);
                    if(image.naturalWidth!==32)throw Error('Original image dimensions changed');window.sourceTest=true;
                }catch(e){window.sourceTest=e.message;}})();");
                await Until(async()=>await web.ExecuteScriptAsync("window.sourceTest!==null")=="true","source inspection");
                if(await web.ExecuteScriptAsync("window.sourceTest")!="true")throw new Exception(await web.ExecuteScriptAsync("window.sourceTest"));
                await web.ExecuteScriptAsync("document.querySelector('#desktopPower').click();");
                await Until(async()=>!online&&await web.ExecuteScriptAsync("document.querySelector('#desktopPower').getAttribute('aria-pressed')==='false'")=="true","power off");
                await web.ExecuteScriptAsync(@"window.fixtureResult=null;(async()=>{
                    try{
                        const url='/local/video/3f59770998574a8c80c18ed7d02b5389/hash';
                        const r=await fetch(url,{headers:{Range:'bytes=10-29'}});
                        if(r.status!==206||(await r.arrayBuffer()).byteLength!==20)throw Error('Range response failed');
                        const video=document.createElement('video');video.muted=true;document.body.append(video);video.src=url;
                        await new Promise((resolve,reject)=>{video.onloadedmetadata=resolve;video.onerror=()=>reject(Error('Video decode failed'));});
                        video.currentTime=1;
                        await new Promise(resolve=>video.onseeked=resolve);
                        await video.play();video.pause();video.remove();
                        window.fixtureResult='passed';
                    }catch(e){window.fixtureResult=e.message;}
                })();");
                await Until(async()=>await web.ExecuteScriptAsync("window.fixtureResult!==null")=="true","video streaming");
                var result=await web.ExecuteScriptAsync("window.fixtureResult");
                if(result!="\"passed\"")throw new Exception("Media test: "+result);
                await web.ExecuteScriptAsync(@"openMedia({id:'3f59770998574a8c80c18ed7d02b5389',kind:'video',local:'hash',width:320,height:240,created:100});
                    document.querySelector('#libraryFullscreen').click()");
                await Until(async()=>app.beforeFullscreen.HasValue&&await web.ExecuteScriptAsync("!!document.querySelector('#viewer.libraryFullscreen video') && document.querySelector('#viewer').clientWidth===innerWidth")=="true","full screen Library video");
                await web.ExecuteScriptAsync("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
                await Until(()=>Task.FromResult(!app.beforeFullscreen.HasValue&&app.monitor.Bounds==studioBounds),"exit Library full screen");
                await web.ExecuteScriptAsync("closeViewer(true)");
                await web.ExecuteScriptAsync(@"window.devicePreviewResult=null;(async()=>{
                    const originalFetch=window.fetch;
                    try{
                        const scope='native-smoke-'+Date.now();localStorage.setItem('previewSmokeScope',scope);
                        const item={id:'native',kind:'loras',name:'Pottery',images:[0,1,2].map(i=>({source:'fixture-'+i,path:'model-preview/native/'+i}))};
                        localStorage.setItem('previewSmokeItem',JSON.stringify(item));
                        window.fetch=(url,options)=>originalFetch(String(url).startsWith('/model-preview/native/')?'/source/11111111-1111-4111-8111-111111111111/upload':url,options);
                        const cache=new ListingPreviewCache({scope,canDownload:()=>true});
                        await cache.register([item]);await cache.ensure(item,item.images);
                        if(cache.samples(item).length!==3)throw Error('Native preview cache incomplete');
                        const image=new Image();image.src=cache.url(item,item.images[0]);await image.decode();
                        if(image.naturalWidth!==32)throw Error('Native preview blob decode failed');
                        cache.close();window.devicePreviewResult=true;
                    }catch(e){window.devicePreviewResult=e.message;}finally{window.fetch=originalFetch;}
                })();");
                await Until(async()=>await web.ExecuteScriptAsync("window.devicePreviewResult!==null")=="true","device preview cache");
                if(await web.ExecuteScriptAsync("window.devicePreviewResult")!="true")throw new Exception(await web.ExecuteScriptAsync("window.devicePreviewResult"));
                if(ExternalListing("https://civitai.com/user/Fixture")!="https://civitai.red/user/Fixture")throw new Exception("Listing host normalization failed");
                bool rejected=false;try{ExternalListing("https://evil.test/user/Fixture");}catch{rejected=true;}
                if(!rejected)throw new Exception("Untrusted listing allowed");
                var processId=web.BrowserProcessId;
                await web.ExecuteScriptAsync("window.parkMarker=42");
                app.CollapseDesktop();
                await Until(()=>Task.FromResult(!app.expanded&&app.desktop!=null&&web.IsSuspended&&app.compactPanel.Visible&&!grip.Visible),"collapse suspended");
                var processes=web.Environment.GetProcessInfos().Select(info=>System.Diagnostics.Process.GetProcessById(info.ProcessId)).ToList();
                try{
                    var cpuStart=processes.Sum(p=>p.TotalProcessorTime.TotalMilliseconds);
                    await Task.Delay(2000);
                    foreach(var proc in processes)proc.Refresh();
                    Console.WriteLine("Parked WebView2 processes: "+processes.Count+", private commit: "+processes.Sum(p=>p.PrivateMemorySize64)/1048576+" MiB, CPU over 2s: "+(processes.Sum(p=>p.TotalProcessorTime.TotalMilliseconds)-cpuStart)+" ms");
                }finally{foreach(var proc in processes)proc.Dispose();}
                app.ExpandDesktop();
                if(web!=app.desktop.CoreWebView2||await web.ExecuteScriptAsync("window.parkMarker")!="42")throw new Exception("Studio state lost on resume");
                app.CollapseDesktop();
                await Until(()=>Task.FromResult(web.IsSuspended&&app.compactPanel.Visible),"repark");
                app.ReleaseDesktop();
                await Until(()=>Task.FromResult(!System.Diagnostics.Process.GetProcessesByName("msedgewebview2").Any(p=>p.Id==processId)),"browser process release");
                app.ExpandDesktop();
                await Until(async()=>app.desktop!=null&&app.desktop.CoreWebView2!=null&&await app.desktop.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('#desktopPower')")=="true","reopen");
                await app.desktop.CoreWebView2.ExecuteScriptAsync(@"window.previewReopen=null;(async()=>{try{
                    const item=JSON.parse(localStorage.getItem('previewSmokeItem'));
                    const cache=new ListingPreviewCache({scope:localStorage.getItem('previewSmokeScope'),canDownload:()=>false});
                    await cache.ready;await cache.register([item]);await cache.ensure(item,item.images);
                    const image=new Image();image.src=cache.url(item,item.images[1]);await image.decode();
                    window.previewReopen=cache.samples(item).length===3&&image.naturalWidth===32;cache.close();
                }catch(e){window.previewReopen=e.message;}})();");
                await Until(async()=>await app.desktop.CoreWebView2.ExecuteScriptAsync("window.previewReopen!==null")=="true","preview cache after browser restart");
                if(await app.desktop.CoreWebView2.ExecuteScriptAsync("window.previewReopen")!="true")throw new Exception(await app.desktop.CoreWebView2.ExecuteScriptAsync("window.previewReopen"));
                await app.desktop.CoreWebView2.ExecuteScriptAsync("setTimeout(()=>document.querySelector('.desktopClose').click(),100)");
                await Until(()=>Task.FromResult(app.desktop!=null&&app.desktopReady&&app.desktop.CoreWebView2.IsSuspended&&!app.expanded&&!app.monitor.Visible),"X hides studio");
                app.ShowMonitor();app.Server(true,false);
                app.monitor.Close();
                if(app.monitor.IsDisposed||app.monitor.Visible||!app.tray.Visible||!online)throw new Exception("Window close must hide and keep server running");
                app.ShowMonitor();
                var close=app.compactPanel.Controls.Cast<Control>().SelectMany(c=>c.Controls.Cast<Control>()).OfType<Button>().First(b=>b.Text=="×");
                close.PerformClick();
                if(app.monitor.Visible||!app.tray.Visible||!online)throw new Exception("Compact X stopped bridge");
                if(!app.tray.ContextMenuStrip.Items.Cast<ToolStripItem>().Any(i=>i.Text.StartsWith("Close ComfyBridge")))throw new Exception("Tray Close missing");
                app.Server(false,false);
                Console.WriteLine("Native WebView device preview blobs and offline restart cache, chat model selectors and persistence, power on/off, authenticated ping, identity, local range playback, seeking, collapse, browser process release, reopen and hide passed.");
                Environment.ExitCode=0;
                if(inspect){
                    app.ShowMonitor();app.ExpandDesktop();
                    await Until(async()=>app.desktop!=null&&app.desktop.CoreWebView2!=null&&await app.desktop.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('#desktopPower')")=="true","inspection window");
                    await app.desktop.CoreWebView2.ExecuteScriptAsync(@"for(const kind of ['image','video'])state.settings[kind]={width:1024,height:1536,steps:8,cfg:5,denoise:1,frames:240,fps:24,seconds:10,exactFrames:true,model:'Demo model',positive:'A paper boat on a quiet lake.',negative:'',loras:[],seed:'42',batch:1};render();");
                    app.monitor.Show();app.monitor.Activate();
                    Console.WriteLine("Inspection visible="+app.monitor.Visible+" bounds="+app.monitor.Bounds+" state="+app.monitor.WindowState);
                }
            }catch(Exception error){Console.Error.WriteLine(error);Environment.ExitCode=1;}
            finally{if(!inspect||Environment.ExitCode!=0){app.ReleaseDesktop();app.Server(false,false);app.tray.Visible=false;app.timer.Stop();CloseStudio();app.monitor.Dispose();Application.ExitThread();}}
        };kick.Start();Application.Run(app);
    }
}
