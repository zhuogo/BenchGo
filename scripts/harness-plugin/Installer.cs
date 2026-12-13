using System;
using System.IO;
using System.Text;
using System.Reflection;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using System.Threading.Tasks;
using Microsoft.Win32;

class Installer : Form {
    const string App = "DeepSeek Harness.exe";
    const string TitleText = "BenchGo  插件管理器";
    string host = Locate();
    Label location = new Label();
    TextBox output = new TextBox();
    FlowLayoutPanel actions = new FlowLayoutPanel();
    Button browse = new Button();
    bool busy;

    static bool Valid(string file) {
        if (String.IsNullOrEmpty(file) || !File.Exists(file) || !Path.IsPathRooted(file) ||
            !String.Equals(Path.GetFileName(file), App, StringComparison.OrdinalIgnoreCase)) return false;
        var resources = Path.Combine(Path.GetDirectoryName(file), "resources");
        return File.Exists(Path.Combine(resources, "app.asar")) &&
            File.Exists(Path.Combine(resources, "runtime", "cli", "bin", "dsh.cmd"));
    }

    static string Locate() {
        var explicitPath = Environment.GetEnvironmentVariable("BENCHGO_HARNESS_EXE");
        if (!String.IsNullOrEmpty(explicitPath)) return Valid(explicitPath) ? explicitPath : "";
        using (var apps = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall")) {
            if (apps != null) foreach (var sub in apps.GetSubKeyNames()) using (var entry = apps.OpenSubKey(sub)) {
                if (entry == null || !Convert.ToString(entry.GetValue("DisplayName")).StartsWith("DeepSeek Harness", StringComparison.OrdinalIgnoreCase)) continue;
                var path = Path.Combine(Convert.ToString(entry.GetValue("InstallLocation")),App);
                if (Valid(path)) return path;
            }
        }
        foreach (var folder in new [] { "DeepSeek Harness", "deepseek-harness", "dsh-desktop" }) {
            var path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs",folder,App);
            if (Valid(path)) return path;
        }
        return "";
    }

    static string Quote(string s) {
        if (s.IndexOf('"') >= 0) throw new Exception("无效路径");
        return "\"" + s.TrimEnd('\\') + "\"";
    }

    static string Run(string exe, string action, string source) {
        if (!Valid(exe)) throw new Exception("未找到官方桌面。请选择 DeepSeek Harness.exe，命令行可设置 BENCHGO_HARNESS_EXE。");
        if (action != "status" && action != "check") {
            foreach (var process in Process.GetProcessesByName("DeepSeek Harness")) using(process) {
                try { if (!String.Equals(process.MainModule.FileName,exe,StringComparison.OrdinalIgnoreCase)) continue; }
                catch { }
                throw new Exception("请从系统托盘完全退出 DeepSeek Harness，再继续。");
            }
        }
        var script = Path.Combine(Path.GetTempPath(), "benchgo-" + Guid.NewGuid().ToString("N") + ".cjs");
        using (var file = new FileStream(script, FileMode.CreateNew, FileAccess.Write))
        using (var data = Assembly.GetExecutingAssembly().GetManifestResourceStream("manager")) data.CopyTo(file);
        try {
            var info = new ProcessStartInfo(exe, Quote(script) + " " + Quote(action) + (String.IsNullOrEmpty(source) ? "" : " " + Quote(Path.GetFullPath(source))));
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardOutput = info.RedirectStandardError = true;
            info.StandardOutputEncoding = info.StandardErrorEncoding = Encoding.UTF8;
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("ELECTRON_NO_ASAR");
            info.EnvironmentVariables["ELECTRON_RUN_AS_NODE"] = "1";
            using (var p = Process.Start(info)) {
                var error = p.StandardError.ReadToEndAsync();
                var result = p.StandardOutput.ReadToEnd();
                p.WaitForExit();
                if (p.ExitCode != 0) throw new Exception(error.Result.Trim());
                return result.Trim();
            }
        } finally { File.Delete(script); }
    }

    void Caption(string text, int top, float size, bool bold) {
        var label = new Label { Text=text, ForeColor=Color.FromArgb(42,46,37), Font=new Font(Font.FontFamily, size, bold ? FontStyle.Bold : FontStyle.Regular) };
        label.SetBounds(30,top,560,36);
        Controls.Add(label);
    }
    Installer() {
        Text = TitleText;
#if FIXTURE
        Text += "  ·  本地测试";
#endif
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        AutoScaleMode = AutoScaleMode.Dpi;
        Font = new Font("Microsoft YaHei UI", 10);
        BackColor = Color.FromArgb(250,250,247);
        ClientSize = new Size(618,442);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        Caption(TitleText, 24, 17, true);
        Caption("只安装插件，保留原有会话、设置和其他插件。", 69, 10, false);
        location.SetBounds(30,115,450,48);
        location.AutoEllipsis = true;
        Controls.Add(location);
        browse.SetBounds(490,110,96,34);
        browse.Text = "选择应用";
        browse.Click += async delegate {
            using(var chooser = new OpenFileDialog { Filter="DeepSeek Harness|DeepSeek Harness.exe", CheckFileExists=true }) {
                if (chooser.ShowDialog()==DialogResult.OK) { host=chooser.FileName; await InvokeManager("status"); }
            }
        };
        Controls.Add(browse);
        output.SetBounds(30,170,558,125);
        output.Multiline = output.ReadOnly = true;
        output.ScrollBars = ScrollBars.Vertical;
        output.BackColor = Color.White;
        output.BorderStyle = BorderStyle.FixedSingle;
        Controls.Add(output);
        Caption("操作前请完全退出 Harness。卸载后保留插件数据。",313,9,false);
        actions.SetBounds(26,357,578,66);
        Controls.Add(actions);
        var commands = new [] {"install","check","update","rollback","uninstall","recover"};
        var names = new [] {"安装插件","检查更新","更新","回退","卸载","恢复"};
        for(int i=0;i<commands.Length;i++){
            var action=commands[i];
            var btn = new Button { Text=names[i], Width=i<2 ? 105 : 78, Height=41, FlatStyle=FlatStyle.Flat };
            btn.FlatAppearance.BorderColor = Color.FromArgb(217,220,211);
            if(i==0){ btn.BackColor=Color.FromArgb(40,45,36);btn.ForeColor=Color.White; }
            btn.Click += async delegate {
                if((action=="uninstall" || action=="rollback" || action=="recover") &&
                   MessageBox.Show("确认" + btn.Text + " BenchGo 插件？",TitleText,MessageBoxButtons.OKCancel)!=DialogResult.OK)return;
                await InvokeManager(action);
            };
            actions.Controls.Add(btn);
        }
        Shown += async delegate {
            await InvokeManager("status");
#if FIXTURE
            var capture = Environment.GetEnvironmentVariable("BENCHGO_FIXTURE_SCREENSHOT");
            if (!String.IsNullOrEmpty(capture)) {
                using(var bitmap = new Bitmap(Width, Height)) {
                    DrawToBitmap(bitmap, new Rectangle(0,0,Width,Height));
                    bitmap.Save(capture, System.Drawing.Imaging.ImageFormat.Png);
                }
                Close();
            }
#endif
        };
        FormClosing += delegate(object sender,FormClosingEventArgs e){ if(busy)e.Cancel=true; };
    }
    async Task InvokeManager(string action) {
        location.Text = String.IsNullOrEmpty(host) ? "尚未选择官方桌面" : host;
        busy=true;
        actions.Enabled=browse.Enabled=false;
        output.Text = action=="status" ? "正在检测应用和配置…" : "正在处理，请稍候。下载与校验可能需要几分钟。";
        string source = null;
#if FIXTURE
        source=Environment.GetEnvironmentVariable("BENCHGO_FIXTURE_SOURCE");
#endif
        try { output.Text=(await Task.Run(()=>Run(host,action,source))).Replace("\r","").Replace("\n","\r\n"); }
        catch(Exception e){ output.Text=e.Message; }
        finally { busy=false; browse.Enabled=true; actions.Enabled=Valid(host); }
    }

    [STAThread]
    static int Main(string[] args) {
#if GUI
        Application.EnableVisualStyles();
        Application.Run(new Installer());
#else
        Console.OutputEncoding = Encoding.UTF8;
        try { Console.WriteLine(Run(Locate(), args.Length>0 ? args[0] : "status",args.Length>1 ? args[1] : null)); }
        catch(Exception e){ Console.Error.WriteLine(e.Message); return 1; }
#endif
        return 0;
    }
}
