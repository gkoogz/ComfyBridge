using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

// Owned by the tray. The generation worker can still retire after 90 idle seconds.
internal sealed class AgentHealth {
    readonly string gate, state, root, cli;
    readonly Timer timer;
    volatile string service="checking", router="checking";
    DateTime nextService, nextRouter;
    internal AgentHealth(string data) {
        gate=Path.Combine(data,"opencode-gate.key");
        state=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),@".local\state\opencode\service.json");
        string local=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        root=Path.Combine(local,"OpenCode-Inkling");
        cli=Path.Combine(local,@"Programs\ai.opencode.desktop\resources\opencode-cli.exe");
        timer=new Timer(Check,null,Timeout.Infinite,Timeout.Infinite);
        timer.Change(0,Timeout.Infinite);
    }
    internal object Snapshot { get { return new {service=service,router=router}; } }
    internal string Label { get { return "OpenCode "+service+"  ·  Inkling "+router; } }

    // Re-arm after the probes finish. A slow listener cannot stack timer callbacks.
    void Check(object unused) {
        if(!File.Exists(gate)) {
            service=router="unlinked";
            timer.Change(15000,Timeout.Infinite);
            return;
        }
        try { service=Probe(false,ref nextService); } catch(Exception) { service="unavailable"; }
        try { router=Probe(true,ref nextRouter); } catch(Exception) { router="unavailable"; }
        if(service=="ready")nextService=DateTime.MinValue;
        if(router=="ready")nextRouter=DateTime.MinValue;
        timer.Change(service=="starting"||router=="starting"?2000:8000,Timeout.Infinite);
    }
    // Only read the installed launcher's literal path. Never evaluate script contents.
    string RouterExe() {
        string script=Path.Combine(root,"Ensure-InklingBackend.ps1");
        if(!File.Exists(script))return null;
        var match=Regex.Match(File.ReadAllText(script),@"(?im)^[ \t]*\$server\s*=\s*'([A-Z]:\\[^'\r\n]+\\llama-server\.exe)'");
        return match.Success?match.Groups[1].Value:null;
    }
    [DllImport("iphlpapi.dll")]
    static extern uint GetExtendedTcpTable(IntPtr buffer,ref int size,bool sorted,int family,int table,int reserved);
    // Verify the loopback listener before sending a private local API key.
    static int RouterOwner() {
        int size=0;
        GetExtendedTcpTable(IntPtr.Zero,ref size,false,2,3,0);
        if(size<4)return -1;
        IntPtr buf=Marshal.AllocHGlobal(size);
        try {
            if(GetExtendedTcpTable(buf,ref size,false,2,3,0)!=0)return -1;
            int count=Marshal.ReadInt32(buf);
            for(int n=0;n<count;n++){
                int offset=4+24*n;
                int addr=Marshal.ReadInt32(buf,offset+4);
                if((addr==0x0100007f||addr==0)&&IPAddress.NetworkToHostOrder(Marshal.ReadInt16(buf,offset+8))==18770)
                    return Marshal.ReadInt32(buf,offset+20);
            }
            return 0;
        } finally { Marshal.FreeHGlobal(buf); }
    }
    string Probe(bool model,ref DateTime next) {
        var serializer=new JavaScriptSerializer();
        string endpoint,auth;
        if(model) {
            string key=Path.Combine(root,"api-key.txt");
            if(!File.Exists(key)||!File.Exists(Path.Combine(root,"inkling.ini")))return "unconfigured";
            int pid=RouterOwner();
            if(pid==0)return Start(true,ref next);
            if(pid<0)return "checking";
            using(var owner=Process.GetProcessById(pid)){
                string path=owner.MainModule.FileName,expected=RouterExe();
                if(!String.Equals(Path.GetFileName(path),"llama-server.exe",StringComparison.OrdinalIgnoreCase)||
                   (expected!=null&&!String.Equals(path,expected,StringComparison.OrdinalIgnoreCase)))return "port occupied";
            }
            endpoint="http://127.0.0.1:18770/models";
            auth="Bearer "+File.ReadAllText(key).Trim();
        } else {
            if(!File.Exists(state))return Start(false,ref next);
            var config=serializer.Deserialize<Dictionary<string,string>>(File.ReadAllText(state));
            var url=new Uri(config["url"]);
            if(url.Scheme!="http"||!url.IsLoopback||!(url.Host=="127.0.0.1"||url.Host=="localhost"||url.Host=="[::1]")||url.UserInfo!=""||url.PathAndQuery!="/"||
               url.Fragment!=""||String.IsNullOrEmpty(config["password"]))return "configuration error";
            endpoint=url.GetLeftPart(UriPartial.Authority)+"/api/session/active";
            auth="Basic "+Convert.ToBase64String(Encoding.UTF8.GetBytes("opencode:"+config["password"]));
        }
        var req=(HttpWebRequest)WebRequest.Create(endpoint);
        req.Proxy=null;req.AllowAutoRedirect=false;req.KeepAlive=false;
        req.Timeout=2500;req.ReadWriteTimeout=2500;req.Headers["Authorization"]=auth;
        try {
            using(var res=(HttpWebResponse)req.GetResponse())
            using(var input=new StreamReader(res.GetResponseStream())) {
                if(res.StatusCode!=HttpStatusCode.OK)return "unavailable";
                var body=serializer.DeserializeObject(input.ReadToEnd()) as Dictionary<string,object>;
                if(body==null)return "invalid response";
                if(model) {
                    var items=body.ContainsKey("data")?body["data"] as object[]:null;
                    if(items==null)return "invalid response";
                    foreach(var item in items) {
                        var entry=item as Dictionary<string,object>;
                        if(entry!=null&&entry.ContainsKey("id")&&Convert.ToString(entry["id"]).StartsWith("inkling-"))return "ready";
                    }
                    return "model missing";
                }
                return body.ContainsKey("error")?"unavailable":"ready";
            }
        } catch(WebException e) {
            using(var response=e.Response as HttpWebResponse) {
                if(response!=null)return (int)response.StatusCode==401||(int)response.StatusCode==403?"auth failed":"unavailable";
            }
            // Never launch a competing process on timeouts or authentication errors.
            if(e.Status!=WebExceptionStatus.ConnectFailure)return "unresponsive";
            return Start(model,ref next);
        }
    }
    string Start(bool model,ref DateTime next) {
        if(DateTime.UtcNow<next)return next-DateTime.UtcNow>TimeSpan.FromSeconds(16)?"starting":"retrying";
        string executable=model?RouterExe():cli;
        if(!File.Exists(executable))return "launcher missing";
        next=DateTime.UtcNow.AddSeconds(30);
        var info=new ProcessStartInfo(executable,model?
            "--host 127.0.0.1 --port 18770 --no-webui --models-preset \""+Path.Combine(root,"inkling.ini")+"\" --models-max 1 --api-key-file \""+Path.Combine(root,"api-key.txt")+"\"":"service start");
        if(model)info.WorkingDirectory=root;
        info.CreateNoWindow=true;info.UseShellExecute=false;info.WindowStyle=ProcessWindowStyle.Hidden;
        using(Process.Start(info)){}
        return "starting";
    }
}
