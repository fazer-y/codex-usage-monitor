using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Automation;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;
using Forms = System.Windows.Forms;

internal sealed partial class MonitorWindow : Window
{
    private const int StripWidth = 550;
    private const int StripHeight = 34;
    private const int StripRowHeight = 30;
    private const int ModelHeight = 16;
    private static readonly FontFamily UiFontFamily = new FontFamily("Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI");
    [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out NativeRect rect);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    private Process backend;
    private StreamWriter input;
    private IntPtr handle;
    private bool stopping, dragging, expanded, folded, docked = true, detailsBelow = true;
    private Brush surface, ink, muted, accent, line, stripLine, stripLineHover, soft;
    private Dictionary<string, object> colors = new Dictionary<string, object>();
    private Dictionary<string, object> labels = new Dictionary<string, object>();
    private Dictionary<string, object> latest;
    private readonly Border panel = new Border();
    private readonly Grid layout = new Grid();
    private readonly Grid strip = new Grid();
    private readonly StackPanel model = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, Height = ModelHeight };
    private readonly StackPanel metrics = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
    private readonly StackPanel actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
    private readonly StackPanel rows = new StackPanel();
    private readonly Button[] tabs = new Button[3];
    private ScrollViewer scroller;
    private int page;
    private string openDay;
    private Dictionary<string, object> history = new Dictionary<string, object>();
    private readonly Border details = new Border();
    private readonly TextBlock title = new TextBlock(), effort = new TextBlock(), conversation = new TextBlock(), footer = new TextBlock(), cost = new TextBlock();
    private readonly Decorator titleBox;
    private readonly Border effortBadge = new Border();
    private readonly List<Metric> metricItems = new List<Metric>();
    private FrameworkElement bolt, status;
    private Button dockButton, expandButton, foldButton, restoreButton, refreshButton;
    private string lastDetails = "";
    private readonly DispatcherTimer elapsedTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };

    internal MonitorWindow(string node, string[] args)
    {
        Title = "Codex Usage Monitor";
        Width = StripWidth; Height = StripHeight; MinWidth = 1; MinHeight = 1;
        WindowStyle = WindowStyle.None; ResizeMode = ResizeMode.NoResize;
        AllowsTransparency = true; Background = Brushes.Transparent; ShowInTaskbar = false; ShowActivated = false;
        FontFamily = UiFontFamily; FontSize = 11;
        UseLayoutRounding = true; SnapsToDevicePixels = true;
        TextOptions.SetTextFormattingMode(this, TextFormattingMode.Ideal);
        TextOptions.SetTextRenderingMode(this, TextRenderingMode.Grayscale);
        TextOptions.SetTextFormattingMode(panel, TextFormattingMode.Ideal);
        TextOptions.SetTextRenderingMode(panel, TextRenderingMode.Grayscale);
        Typography.SetNumeralAlignment(title, FontNumeralAlignment.Tabular);
        Typography.SetNumeralAlignment(cost, FontNumeralAlignment.Tabular);
        titleBox = new ModelLabel(title) { Margin = new Thickness(0, 0, 5, 0) };
        SetColors(); BuildControls();
        SourceInitialized += delegate {
            handle = new WindowInteropHelper(this).Handle;
        };
        panel.Visibility = Visibility.Hidden;
        Loaded += delegate { if (backend == null) StartBackend(node, args); };
        Activated += delegate { Send("focus", true); };
        Deactivated += delegate { Send("focus", false); };
        SizeChanged += delegate { AdaptMetrics(); };
        DpiChanged += delegate { Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(RefreshStripDpi)); };
        Closing += delegate(object sender, System.ComponentModel.CancelEventArgs e) {
            if (!stopping) { e.Cancel = true; Send("folded", true); }
        };
        Closed += delegate { elapsedTimer.Stop(); if (backend != null && !backend.HasExited) { try { backend.StandardInput.Close(); if (!backend.WaitForExit(4000)) backend.Kill(); } catch (InvalidOperationException) { } } };
        elapsedTimer.Tick += delegate { if (IsVisible) UpdateElapsed(); };
        elapsedTimer.Start();
    }

    private void StartBackend(string node, string[] args)
    {
        var childArgs = new List<string> { System.IO.Path.Combine(NativeLauncher.Source, "desktop", "native-main.js") };
        childArgs.AddRange(args.Where(value => value == "--managed" || value == "--show"));
        backend = new Process { StartInfo = NativeLauncher.NodeProcess(node, childArgs), EnableRaisingEvents = true };
        backend.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
            if (e.Data == null || e.Data.Length > 4 * 1024 * 1024) return;
            try { var value = Json.Decode(e.Data); Dispatcher.BeginInvoke(new Action(() => Receive(value))); }
            catch (ArgumentException) { }
        };
        backend.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) {
            if (String.IsNullOrWhiteSpace(e.Data)) return;
            try { Directory.CreateDirectory(NativeLauncher.UserData); File.AppendAllText(System.IO.Path.Combine(NativeLauncher.UserData, "native.log"), DateTime.UtcNow.ToString("o") + " " + e.Data + Environment.NewLine); } catch (IOException) { }
        };
        backend.Exited += delegate { Dispatcher.BeginInvoke(new Action(() => { stopping = true; Close(); })); };
        backend.Start(); input = backend.StandardInput; input.AutoFlush = true;
        backend.BeginOutputReadLine(); backend.BeginErrorReadLine();
        double scale = Scale();
        var screen = Forms.Screen.FromHandle(handle).WorkingArea;
        bool systemDark = false;
        using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
            if (key != null) systemDark = Convert.ToInt32(key.GetValue("AppsUseLightTheme", 1)) == 0;
        Send(new { method = "ready", data = new { pid = Process.GetCurrentProcess().Id, scale = scale,
            locale = CultureInfo.CurrentUICulture.Name, systemDark = systemDark,
            workArea = new { x = screen.X, y = screen.Y, width = screen.Width, height = screen.Height } } });
    }

    private double Scale() { try { return GetDpiForWindow(handle) / 96.0; } catch (EntryPointNotFoundException) { return PresentationSource.FromVisual(this).CompositionTarget.TransformToDevice.M11; } }
    private void Send(string method, object value = null) { Send(new { method = method, value = value }); }
    private void Send(object value) { if (input != null && !stopping) try { input.WriteLine(Json.Encode(value)); } catch (IOException) { } catch (ObjectDisposedException) { } }
    private string T(string key, string fallback) { string value = Json.Text(labels, key); return value.Length == 0 ? fallback : value; }

    internal void Reveal()
    {
        Send("show"); Show(); Activate();
    }

    private void Receive(Dictionary<string, object> value)
    {
        var data = Json.Map(Json.Get(value, "data"));
        switch (Json.Text(value, "event")) {
            case "theme":
                colors = Json.Map(Json.Get(data, "colors")); labels = Json.Map(Json.Get(data, "labels"));
                SetColors(); ApplyColors(); BuildContextMenu(); if (latest != null) Render(latest); break;
            case "preferences":
                preferences = data;
                editButton.IsEnabled = HasPreferences;
                BuildContextMenu();
                break;
            case "snapshot": latest = data; if (!folded) Render(data); break;
            case "history":
                history = data;
                if (Json.Flag(value, "reset")) { openDay = null; scroller.ScrollToTop(); }
                if (expanded && page != 0) RenderDetails();
                break;
            case "window": ApplyWindow(data); break;
            case "quit": stopping = true; Close(); break;
        }
    }

    private Brush Color(string key, string fallback)
    {
        string value = Json.Text(colors, key); if (value.Length == 0) value = fallback;
        if (value.Length == 9) value = "#" + value.Substring(7, 2) + value.Substring(1, 6);
        return (Brush)new BrushConverter().ConvertFromString(value);
    }

    private static Brush SoftenBrush(Brush source, double opacity)
    {
        var softened = source.Clone();
        softened.Opacity = opacity;
        return softened;
    }

    private void SetColors()
    {
        surface = Color("surface", "#fafced"); ink = Color("text", "#3f453b"); muted = Color("muted", "#90978a");
        accent = Color("accentText", "#798d38"); line = Color("line", "#e6ebd2"); soft = Color("accentSoft", "#eef2db");
        bool hasCustomLine = colors != null && colors.ContainsKey("line");
        stripLine = colors != null && colors.ContainsKey("stripLine")
            ? Color("stripLine", "#3f453b11")
            : (hasCustomLine ? SoftenBrush(line, 0.45) : Color("stripLine", "#3f453b11"));
        stripLineHover = colors != null && colors.ContainsKey("stripLineHover")
            ? Color("stripLineHover", "#3f453b26")
            : (hasCustomLine ? SoftenBrush(line, 0.85) : Color("stripLineHover", "#3f453b26"));
    }

    private void BuildControls()
    {
        panel.CornerRadius = new CornerRadius(7); panel.BorderThickness = new Thickness(1); panel.Margin = new Thickness(1);
        layout.RowDefinitions.Add(new RowDefinition { Height = new GridLength(StripRowHeight) });
        layout.RowDefinitions.Add(new RowDefinition());
        strip.Margin = new Thickness(6, 0, 4, 0);
        strip.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto }); strip.ColumnDefinitions.Add(new ColumnDefinition()); strip.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var grip = new Canvas { Width = 8, Height = 16, Margin = new Thickness(0, 0, 5, 0) };
        foreach (double x in new double[] { 1, 5 }) foreach (double y in new double[] { 2, 7, 12 }) {
            var dot = new Ellipse { Width = 2, Height = 2, Fill = muted }; Canvas.SetLeft(dot, x); Canvas.SetTop(dot, y); grip.Children.Add(dot);
        }
        model.Children.Add(grip);
        status = new Ellipse { Width = 5, Height = 5, Fill = accent, Margin = new Thickness(0, 0, 5, 0), VerticalAlignment = VerticalAlignment.Center }; model.Children.Add(status);
        title.FontSize = 11; title.MaxWidth = 172; title.TextTrimming = TextTrimming.CharacterEllipsis;
        title.Text = "Waiting for a conversation";
        model.Children.Add(titleBox);
        effort.FontSize = 9;
        effortBadge.CornerRadius = new CornerRadius(4);
        effortBadge.Padding = new Thickness(4, 0, 4, 0);
        effortBadge.Child = new ModelLabel(effort);
        effortBadge.Visibility = Visibility.Collapsed;
        model.Children.Add(effortBadge);
        bolt = Glyph("M13,2 L4,14 L11,14 L10,22 L20,10 L13,10 Z", accent, 12, 14); bolt.Margin = new Thickness(5, 0, 0, 0); bolt.Visibility = Visibility.Collapsed; model.Children.Add(bolt);
        metrics.HorizontalAlignment = HorizontalAlignment.Center; Grid.SetColumn(metrics, 1);
        dockButton = Button("M16,9 L16,4 L17,3 L7,3 L8,4 L8,9 L5,12 L5,14 L19,14 L19,12 Z M12,14 L12,21", () => Send("docked", !docked));
        expandButton = Button("M7,9.5 L12,14.5 L17,9.5", () => Send("expanded"));
        foldButton = Button("M9,6 L15,12 L9,18", () => Send("folded", true));
        actions.Children.Add(dockButton); actions.Children.Add(expandButton); actions.Children.Add(foldButton); Grid.SetColumn(actions, 2);
        strip.Children.Add(model); strip.Children.Add(metrics); strip.Children.Add(actions);
        restoreButton = Button("M15,6 L9,12 L15,18", () => Send("folded", false)); restoreButton.Width = Double.NaN; restoreButton.Height = Double.NaN;
        var body = new DockPanel { Margin = new Thickness(13, 10, 13, 8) };
        var header = new DockPanel { Margin = new Thickness(0, 0, 0, 7) };
        refreshButton = Button("M21,12 A9,9 0 1 1 18.4,5.6 L21,8 M21,3 L21,8 L16,8", () => Send("refresh"));
        DockPanel.SetDock(refreshButton, Dock.Right); header.Children.Add(refreshButton);
        editButton = Button("M4,7 H8 M12,7 H20 M4,17 H12 M16,17 H20 M12,7 A2,2 0 1 1 8,7 A2,2 0 1 1 12,7 M16,17 A2,2 0 1 1 12,17 A2,2 0 1 1 16,17", EditStrip);
        editButton.IsEnabled = HasPreferences;
        editButton.Margin = new Thickness(4, 0, 4, 0);
        DockPanel.SetDock(editButton, Dock.Right); header.Children.Add(editButton);
        conversation.FontSize = 12; conversation.FontWeight = FontWeights.SemiBold; conversation.TextTrimming = TextTrimming.CharacterEllipsis; conversation.VerticalAlignment = VerticalAlignment.Center; header.Children.Add(conversation);
        DockPanel.SetDock(header, Dock.Top); body.Children.Add(header);
        var bottom = new StackPanel { Margin = new Thickness(0, 8, 0, 0) }; cost.FontSize = 10; footer.FontSize = 10; footer.TextWrapping = TextWrapping.Wrap; bottom.Children.Add(cost); bottom.Children.Add(footer);
        DockPanel.SetDock(bottom, Dock.Bottom); body.Children.Add(bottom);
        var pages = new System.Windows.Controls.Primitives.UniformGrid { Rows = 1, Columns = 3, MaxWidth = 306,
            HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 0, 0, 6) };
        for (int i = 0; i < tabs.Length; i++) {
            int index = i;
            var tab = new Button { Height = 23, FontSize = 11, BorderThickness = new Thickness(), Template = FlatTemplate(true) };
            tab.Click += delegate { SelectPage(index); };
            tab.MouseEnter += delegate { tab.Background = soft; };
            tab.MouseLeave += delegate { tab.Background = page == index ? soft : Brushes.Transparent; };
            tabs[i] = tab; pages.Children.Add(tab);
        }
        DockPanel.SetDock(pages, Dock.Top); body.Children.Add(pages);
        scroller = CreateDetailsScroller(); body.Children.Add(scroller);
        details.Child = body; details.Visibility = Visibility.Collapsed;
        Grid.SetRow(details, 1); layout.Children.Add(strip); layout.Children.Add(details); panel.Child = layout; Content = panel;
        panel.MouseEnter += delegate { UpdatePanelBorder(); };
        panel.MouseLeave += delegate { UpdatePanelBorder(); };
        panel.MouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e) {
            if (expanded && IsWithin(e.OriginalSource as DependencyObject, details)) return;
            DependencyObject item = e.OriginalSource as DependencyObject;
            while (item != null) { if (item is Button || item is TextBox) return; item = FindParentElement(item); }
            NativeRect original;
            if (!GetWindowRect(handle, out original) || e.LeftButton != MouseButtonState.Pressed) return;
            dragging = true;
            try { DragMove(); } finally {
                dragging = false; NativeRect bounds;
                if (GetWindowRect(handle, out bounds) && (original.Left != bounds.Left || original.Top != bounds.Top))
                    Send(new { method = "dragged", data = new { scale = Scale(), bounds = new { x = bounds.Left, y = bounds.Top, width = bounds.Right - bounds.Left, height = bounds.Bottom - bounds.Top } } });
            }
        };
        ApplyColors();
    }

    private static DependencyObject FindParentElement(DependencyObject value) { return value is Visual || value is System.Windows.Media.Media3D.Visual3D ? VisualTreeHelper.GetParent(value) : LogicalTreeHelper.GetParent(value); }
    private static bool IsWithin(DependencyObject item, DependencyObject container) { while (item != null) { if (item == container) return true; item = FindParentElement(item); } return false; }
    private static FrameworkElement Glyph(string geometry, Brush brush, double width, double height)
    {
        var canvas = new Canvas { Width = 24, Height = 24 };
        canvas.Children.Add(new System.Windows.Shapes.Path { Data = Geometry.Parse(geometry), Stroke = brush, StrokeThickness = 1.6,
            StrokeLineJoin = PenLineJoin.Round, StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round });
        return new Viewbox { Width = width, Height = height, Stretch = Stretch.Uniform, Child = canvas,
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    }

    private ScrollViewer CreateDetailsScroller()
    {
        return CreateScroller(rows);
    }

    private static ScrollViewer CreateScroller(UIElement content)
    {
        const string template = @"<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
            xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml' TargetType='{x:Type ScrollViewer}'>
            <Grid>
              <Grid.ColumnDefinitions><ColumnDefinition/><ColumnDefinition Width='8'/></Grid.ColumnDefinitions>
              <ScrollContentPresenter x:Name='PART_ScrollContentPresenter' Content='{TemplateBinding Content}'
                  ContentTemplate='{TemplateBinding ContentTemplate}' CanContentScroll='False' Margin='0,0,5,0'/>
              <ScrollBar x:Name='PART_VerticalScrollBar' Grid.Column='1' Width='5' MinWidth='0' MaxWidth='5' Orientation='Vertical'
                  OverridesDefaultStyle='True' HorizontalAlignment='Center'
                  Minimum='0' Maximum='{TemplateBinding ScrollableHeight}' ViewportSize='{TemplateBinding ViewportHeight}'
                  Value='{Binding VerticalOffset, RelativeSource={RelativeSource TemplatedParent}, Mode=OneWay}'
                  Visibility='{TemplateBinding ComputedVerticalScrollBarVisibility}' Background='Transparent'>
                <ScrollBar.Template><ControlTemplate TargetType='{x:Type ScrollBar}'>
                  <Track x:Name='PART_Track' IsDirectionReversed='True'>
                    <Track.DecreaseRepeatButton><RepeatButton Command='{x:Static ScrollBar.PageUpCommand}' Opacity='0' Focusable='False'/></Track.DecreaseRepeatButton>
                    <Track.Thumb><Thumb Background='{DynamicResource MonitorScrollThumb}'>
                      <Thumb.Template><ControlTemplate TargetType='{x:Type Thumb}'>
                        <Border Background='{TemplateBinding Background}' CornerRadius='2.5'/>
                      </ControlTemplate></Thumb.Template>
                      <Thumb.Style><Style TargetType='{x:Type Thumb}'><Setter Property='Opacity' Value='0.35'/><Style.Triggers>
                        <Trigger Property='IsMouseOver' Value='True'><Setter Property='Opacity' Value='0.7'/></Trigger>
                        <Trigger Property='IsDragging' Value='True'><Setter Property='Opacity' Value='0.9'/></Trigger>
                      </Style.Triggers></Style></Thumb.Style>
                    </Thumb></Track.Thumb>
                    <Track.IncreaseRepeatButton><RepeatButton Command='{x:Static ScrollBar.PageDownCommand}' Opacity='0' Focusable='False'/></Track.IncreaseRepeatButton>
                  </Track>
                </ControlTemplate></ScrollBar.Template>
              </ScrollBar>
            </Grid>
          </ControlTemplate>";
        return new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Content = content,
            Template = (ControlTemplate)XamlReader.Parse(template) };
    }
    private Button Button(string geometry, Action action)
    {
        var button = new Button { Width = 21, Height = 24, Padding = new Thickness(2), BorderThickness = new Thickness(), Background = Brushes.Transparent, Content = Glyph(geometry, muted, 14, 14) };
        button.Template = FlatTemplate(true);
        button.MouseEnter += delegate { button.Background = soft; }; button.MouseLeave += delegate { button.Background = Brushes.Transparent; };
        button.Click += delegate { action(); }; return button;
    }

    private static ControlTemplate FlatTemplate(bool center, Type controlType = null)
    {
        var template = new ControlTemplate(controlType ?? typeof(Button));
        var border = new FrameworkElementFactory(typeof(Border)); border.SetValue(Border.CornerRadiusProperty, new CornerRadius(5)); border.SetValue(Border.BackgroundProperty, Brushes.Transparent);
        border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Control.BackgroundProperty));
        var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
        presenter.SetValue(HorizontalAlignmentProperty, center ? HorizontalAlignment.Center : HorizontalAlignment.Stretch);
        presenter.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
        border.AppendChild(presenter); template.VisualTree = border;
        return template;
    }

    private void SelectPage(int index)
    {
        if (page == index) return;
        page = index;
        scroller.ScrollToTop();
        StyleTabs();
        RenderDetails();
    }

    private void StyleTabs()
    {
        var names = new[] { T("overview", "Overview"), T("byModel", "Models"), T("byDate", "Dates") };
        for (int i = 0; i < tabs.Length; i++) {
            tabs[i].Content = new TextBlock { Text = names[i], Margin = new Thickness(7, 0, 7, 0),
                Foreground = page == i ? accent : ink, FontWeight = page == i ? FontWeights.SemiBold : FontWeights.Normal };
            tabs[i].Background = page == i ? soft : Brushes.Transparent;
            AutomationProperties.SetName(tabs[i], names[i]);
        }
    }

    private void UpdatePanelBorder()
    {
        if (expanded && !folded)
            panel.BorderBrush = line;
        else if (!docked)
            panel.BorderBrush = panel.IsMouseOver ? line : stripLineHover;
        else
            panel.BorderBrush = panel.IsMouseOver ? stripLineHover : stripLine;
    }

    private void ApplyColors()
    {
        StyleTabs();
        Resources["MonitorScrollThumb"] = muted;
        var fill = surface.Clone(); fill.Opacity = expanded && !folded ? 0.94 : 0.88;
        panel.Background = fill; UpdatePanelBorder(); title.Foreground = ink; effort.Foreground = accent; effortBadge.Background = soft;
        conversation.Foreground = ink; footer.Foreground = muted; cost.Foreground = muted;
        details.BorderBrush = line; details.BorderThickness = detailsBelow ? new Thickness(0, 1, 0, 0) : new Thickness(0, 0, 0, 1);
        SetGlyphColor(bolt, accent); foreach (Button button in new[] { dockButton, expandButton, foldButton, restoreButton, refreshButton, editButton }) if (button != null) SetGlyphColor(button.Content as FrameworkElement, button == dockButton && docked ? accent : muted);
        editButton.ToolTip = T("customizeStrip", "Customize strip");
        AutomationProperties.SetName(editButton, Convert.ToString(editButton.ToolTip));
        dockButton.ToolTip = T(docked ? "detach" : "dockTitlebar", "Dock"); expandButton.ToolTip = T(expanded ? "collapseDetails" : "expandDetails", "Details");
        foldButton.ToolTip = T("foldStrip", "Fold strip"); restoreButton.ToolTip = T("expandStrip", "Expand strip"); refreshButton.ToolTip = T("refresh", "Refresh"); bolt.ToolTip = T("fastMode", "Fast mode enabled");
        AutomationProperties.SetName(dockButton, Convert.ToString(dockButton.ToolTip)); AutomationProperties.SetName(expandButton, Convert.ToString(expandButton.ToolTip)); AutomationProperties.SetName(foldButton, Convert.ToString(foldButton.ToolTip)); AutomationProperties.SetName(restoreButton, Convert.ToString(restoreButton.ToolTip));
    }
    private static void SetGlyphColor(FrameworkElement glyph, Brush color) { var view = glyph as Viewbox; if (view != null) ((System.Windows.Shapes.Path)((Canvas)view.Child).Children[0]).Stroke = color; }

    private void Render(Dictionary<string, object> value)
    {
        if (folded) return;
        title.Text = Json.Text(value, "title"); title.ToolTip = title.Text;
        string level = Json.Text(value, "subtitle"); effort.Text = level.Length > 0 ? Char.ToUpperInvariant(level[0]) + level.Substring(1) : "";
        if (level == "xhigh") effort.Text = "XHigh";
        effortBadge.Visibility = level.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
        bolt.Visibility = Json.Flag(value, "fastMode") ? Visibility.Visible : Visibility.Collapsed;
        ((Ellipse)status).Fill = Json.Text(value, "status") == "ready" ? accent : muted;
        var values = (Json.Get(value, "metrics") as IEnumerable) ?? new object[0];
        var list = values.Cast<object>().Select(Json.Map).ToList();
        if (metricItems.Count != list.Count || metricItems.Where((item, index) => item.Kind != Json.Text(list[index], "kind")).Any()) {
            metrics.Children.Clear(); metricItems.Clear();
            foreach (var item in list) { var metric = new Metric(Json.Text(item, "kind")); metricItems.Add(metric); metrics.Children.Add(metric.Panel); }
        }
        for (int index = 0; index < list.Count; index++) {
            var item = list[index]; var metric = metricItems[index];
            metric.Name.Text = Json.Text(item, "label"); metric.Name.Foreground = muted; metric.Name.Margin = new Thickness(0, 0, metric.Name.Text.Length == 0 ? 0 : 4, 0);
            metric.Value.Text = Json.Text(item, "value");
            metric.Value.Foreground = metric.Kind == "cache" || metric.Kind == "turnCache" ? accent : ink;
            metric.Panel.ToolTip = Json.Text(item, "description");
        }
        AdaptMetrics(); if (expanded) RenderDetails();
    }

    private void RenderDetails()
    {
        if (latest == null) return;
        string section = page == 1 ? "models" : "dates";
        object items = page == 0 ? Json.Get(latest, "rows") : Json.Get(history, section);
        string signature = Json.Encode(new object[] { page, openDay, Json.Get(latest, "conversationTitle"), items,
            Json.Get(latest, "cost"), Json.Get(latest, "footer"), Json.Get(history, "total"), colors });
        if (signature == lastDetails) return; lastDetails = signature;
        conversation.Text = Json.Text(latest, "conversationTitle", "Current conversation");
        conversation.ToolTip = conversation.Text;
        cost.Text = page == 0 ? Json.Text(latest, "cost") : Json.Text(history, "total");
        cost.TextWrapping = TextWrapping.Wrap;
        footer.Text = page == 0 ? Json.Text(latest, "footer") : page == 2 ? T("localDates", "Local dates") + " · API Standard" : "API Standard";
        rows.Children.Clear();
        foreach (object item in (items as IEnumerable) ?? new object[0]) {
            if (page != 0) { AddHistoryRow(Json.Map(item), false); continue; }
            var data = Json.Map(item); var row = new Grid { Margin = new Thickness(0, 4, 0, 4) };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star), MaxWidth = 118 });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(2.4, GridUnitType.Star) });
            var tooltip = Json.Text(data, "tooltip");
            if (tooltip.Length > 0) { row.Background = Brushes.Transparent; row.ToolTip = tooltip; }
            row.Children.Add(new TextBlock { Text = Json.Text(data, "label"), Foreground = muted, TextWrapping = TextWrapping.Wrap });
            var text = new TextBlock { Text = Json.Text(data, "value"), Foreground = ink, TextWrapping = TextWrapping.Wrap };
            Typography.SetNumeralAlignment(text, FontNumeralAlignment.Tabular);
            Grid.SetColumn(text, 1); row.Children.Add(text); rows.Children.Add(row);
        }
        if (page != 0 && rows.Children.Count == 0)
            rows.Children.Add(new TextBlock { Text = T("noHistory", "Waiting for the first request"), Foreground = muted, TextWrapping = TextWrapping.Wrap });
    }

    private void AddHistoryRow(Dictionary<string, object> item, bool nested)
    {
        string label = Json.Text(item, "label");
        bool day = Json.Get(item, "children") is IEnumerable;
        var card = new StackPanel { Margin = new Thickness(nested ? 22 : 4, 4, 4, 5), ToolTip = Json.Text(item, "tooltip") };
        var head = new WrapPanel();
        if (day) head.Children.Add(Glyph(openDay == label ? "M6,9 L12,15 L18,9" : "M9,6 L15,12 L9,18", accent, 14, 14));
        head.Children.Add(new TextBlock { Text = label, Foreground = ink, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 10, 0) });
        var valueText = new TextBlock { Text = Json.Text(item, "value") + "  ·  " + Json.Text(item, "price"), Foreground = accent, FontWeight = FontWeights.SemiBold };
        Typography.SetNumeralAlignment(valueText, FontNumeralAlignment.Tabular);
        head.Children.Add(valueText);
        card.Children.Add(head);
        var detailText = new TextBlock { Text = Json.Text(item, "detail"), Foreground = muted,
            Margin = new Thickness(0, 2, 0, 3), TextWrapping = TextWrapping.Wrap, FontSize = 10.5 };
        Typography.SetNumeralAlignment(detailText, FontNumeralAlignment.Tabular);
        card.Children.Add(detailText);
        if (!nested) {
            double share = Math.Max(0, Math.Min(1, Json.Number(item, "share")));
            var track = new Grid { Height = 2, Background = soft };
            track.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(share, GridUnitType.Star) });
            track.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1 - share, GridUnitType.Star) });
            track.Children.Add(new Border { Background = accent, CornerRadius = new CornerRadius(1) });
            card.Children.Add(track);
        }
        if (!day) { rows.Children.Add(card); return; }
        var toggle = new Button { Content = card, Template = FlatTemplate(false), Background = Brushes.Transparent, Cursor = Cursors.Hand };
        AutomationProperties.SetName(toggle, label);
        toggle.MouseEnter += delegate { toggle.Background = soft; };
        toggle.MouseLeave += delegate { toggle.Background = Brushes.Transparent; };
        toggle.Click += delegate { openDay = openDay == label ? null : label; RenderDetails(); };
        rows.Children.Add(toggle);
        if (openDay == label) foreach (object child in (IEnumerable)Json.Get(item, "children")) AddHistoryRow(Json.Map(child), true);
    }

    private void RefreshStripDpi()
    {
        // A move between displays can keep the same logical width but change glyph advances.
        title.InvalidateMeasure();
        titleBox.InvalidateMeasure();
        effort.InvalidateMeasure();
        effortBadge.InvalidateMeasure();
        bolt.InvalidateMeasure();
        foreach (var item in metricItems) {
            item.Name.InvalidateMeasure();
            item.Value.InvalidateMeasure();
            item.Panel.InvalidateMeasure();
        }
        AdaptMetrics();
    }

    private void AdaptMetrics()
    {
        if (folded) return;
        FitMetrics(ActualWidth);
    }

    private void FitMetrics(double width)
    {
        // Measure badges, buttons and padding before allocating the title and counters.
        effortBadge.Visibility = width >= 230 && effort.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        bolt.Visibility = width >= 210 && latest != null && Json.Flag(latest, "fastMode") ? Visibility.Visible : Visibility.Collapsed;
        var limit = new Size(Double.PositiveInfinity, StripRowHeight);
        actions.Measure(limit);
        double available = Math.Max(0, width - actions.DesiredSize.Width - 16);
        // WPF may reuse a parent panel's previous measurement until layout runs.
        // Measure each changed child before deciding which metrics fit this frame.
        effort.Measure(limit);
        foreach (FrameworkElement child in model.Children) {
            if (child == titleBox) continue;
            child.Measure(limit);
            available -= child.DesiredSize.Width;
        }
        title.MaxWidth = Math.Max(0, Math.Min(172, available - titleBox.Margin.Right));
        title.Measure(limit);
        double budget = available - title.DesiredSize.Width - titleBox.Margin.Right;
        foreach (var item in metricItems) {
            item.Name.Measure(limit); item.Value.Measure(limit);
            double space = item.Name.DesiredSize.Width + item.Value.DesiredSize.Width
                + item.Panel.Margin.Left + item.Panel.Margin.Right;
            item.Panel.Visibility = space <= budget ? Visibility.Visible : Visibility.Collapsed;
            if (space <= budget) budget -= space;
        }
    }

    private void ApplyWindow(Dictionary<string, object> data)
    {
        bool wasFolded = folded; folded = Json.Flag(data, "folded"); expanded = Json.Flag(data, "expanded"); docked = Json.Flag(data, "docked"); detailsBelow = Json.Flag(data, "detailsBelow");
        if (settingsPopup != null && (wasFolded != folded || !Json.Flag(data, "visible"))) settingsPopup.IsOpen = false;
        if (wasFolded != folded) panel.Child = folded ? (UIElement)restoreButton : layout;
        details.Visibility = expanded && !folded ? Visibility.Visible : Visibility.Collapsed;
        Grid.SetRow(strip, detailsBelow ? 0 : 1); Grid.SetRow(details, detailsBelow ? 1 : 0);
        layout.RowDefinitions[0].Height = detailsBelow ? new GridLength(StripRowHeight) : new GridLength(1, GridUnitType.Star);
        layout.RowDefinitions[1].Height = detailsBelow ? new GridLength(1, GridUnitType.Star) : new GridLength(StripRowHeight);
        var expandGlyph = (FrameworkElement)expandButton.Content;
        expandGlyph.RenderTransformOrigin = new Point(0.5, 0.5); expandGlyph.RenderTransform = new RotateTransform(expanded == detailsBelow ? 180 : 0);
        if (!dragging) {
            var bounds = Json.Map(Json.Get(data, "bounds"));
            SetWindowPos(handle, Json.Flag(data, "topmost") ? new IntPtr(-1) : new IntPtr(-2),
                (int)Json.Number(bounds, "x"), (int)Json.Number(bounds, "y"), (int)Json.Number(bounds, "width", StripWidth), (int)Json.Number(bounds, "height", StripHeight), 0x0010);
        }
        panel.Visibility = Visibility.Visible;
        if (Json.Flag(data, "visible")) { if (!IsVisible) Show(); } else if (IsVisible && !dragging) Hide();
        ApplyColors(); if (wasFolded && !folded && latest != null) Render(latest); if (expanded) RenderDetails();
    }

    private void UpdateElapsed()
    {
        if (folded || latest == null) return;
        DateTimeOffset started;
        if (!DateTimeOffset.TryParse(Json.Text(latest, "activeTurnStartedAt"), out started)) return;
        var item = metricItems.FirstOrDefault(metric => metric.Kind == "elapsed"); if (item == null) return;
        var duration = DateTimeOffset.UtcNow - started; if (duration.TotalSeconds < 0) return;
        string elapsed = duration.TotalHours >= 1 ? ((int)duration.TotalHours) + "h" + duration.Minutes.ToString("00") + "m"
            : duration.TotalMinutes >= 1 ? ((int)duration.TotalMinutes) + "m" + duration.Seconds.ToString("00") + "s" : duration.TotalSeconds.ToString("0") + "s";
        if (elapsed != item.Value.Text) { item.Value.Text = elapsed; AdaptMetrics(); }
    }

    private void BuildContextMenu()
    {
        var menu = new ContextMenu { FontFamily = FontFamily };
        TextOptions.SetTextFormattingMode(menu, TextFormattingMode.Ideal);
        TextOptions.SetTextRenderingMode(menu, TextRenderingMode.Grayscale);
        Action<string, Action> add = (label, action) => { var item = new MenuItem { Header = label }; item.Click += delegate { action(); }; menu.Items.Add(item); };
        add(T("showStrip", "Show statistics strip"), Reveal);
        if (HasPreferences) add(T("customizeStrip", "Customize strip"), () =>
            Dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(EditStrip)));
        add(T("dockTitlebar", "Center in the Codex titlebar"), () => Send("docked", true));
        add(T("refresh", "Refresh"), () => Send("refresh"));
        menu.Items.Add(new Separator()); add(T("quit", "Quit"), () => Send("quit"));
        panel.ContextMenu = menu;
    }

    private sealed class ModelLabel : Decorator
    {
        internal ModelLabel(TextBlock label) { Child = label; }

        protected override Size ArrangeOverride(Size size)
        {
            // Align the visible capitals with the icon center across font sizes and monitor DPIs.
            var text = (TextBlock)Child;
            var face = new Typeface(text.FontFamily, text.FontStyle, text.FontWeight, text.FontStretch);
            double center = text.BaselineOffset - face.CapsHeight * text.FontSize / 2;
            double scale = VisualTreeHelper.GetDpi(this).DpiScaleY;
            double top = Math.Round((size.Height / 2 - center) * scale) / scale;
            text.Arrange(new Rect(0, top, size.Width, text.DesiredSize.Height));
            return size;
        }
    }

    private sealed class Metric
    {
        internal readonly string Kind;
        internal readonly StackPanel Panel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(4, 0, 4, 0) };
        internal readonly TextBlock Name = new TextBlock { FontSize = 10, VerticalAlignment = VerticalAlignment.Center };
        internal readonly TextBlock Value = new TextBlock { FontSize = 11, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center };
        internal Metric(string kind) { Kind = kind; Typography.SetNumeralAlignment(Value, FontNumeralAlignment.Tabular); Panel.Children.Add(Name); Panel.Children.Add(Value); }
    }
}
