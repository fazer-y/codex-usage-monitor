using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;
using Forms = System.Windows.Forms;

internal sealed partial class MonitorWindow : Window
{
    private const int BarWidth = 340;
    private const int BarHeight = 32;
    private static readonly FontFamily UiFontFamily = new FontFamily("Google Sans Flex, Google Sans, Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI");
    [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out NativeRect rect);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);

    private readonly StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    private readonly Border panel = new Border { CornerRadius = new CornerRadius(7), BorderThickness = new Thickness(1), Margin = new Thickness(1) };
    private readonly DockPanel strip = new DockPanel { Margin = new Thickness(5, 0, 3, 0), ClipToBounds = true };
    private readonly Canvas grip = new Canvas { Width = 7, Height = 13, Margin = new Thickness(0, 0, 4, 0) };
    private readonly Grid identity = new Grid { Height = 16, VerticalAlignment = VerticalAlignment.Center, ClipToBounds = true };
    private readonly TextBlock model = new TextBlock { FontSize = 11.5, TextTrimming = TextTrimming.CharacterEllipsis };
    private readonly TextBlock effort = new TextBlock { FontSize = 10 };
    private readonly Border effortBadge = new Border { Margin = new Thickness(5, 0, 3, 0), Padding = new Thickness(4, 0, 4, 0),
        CornerRadius = new CornerRadius(4), Visibility = Visibility.Collapsed };
    private readonly Border metricArea = new Border { ClipToBounds = true };
    private readonly StackPanel metrics = new StackPanel { Orientation = Orientation.Horizontal };
    private readonly List<double> metricWidths = new List<double>();
    private readonly Button foldButton, restoreButton;
    private Brush surface, line, stripLine, stripLineHover, ink, muted, accent, soft;
    private Dictionary<string, object> labels = new Dictionary<string, object>();
    private Dictionary<string, object> latest;
    private IntPtr handle;
    private bool stopping, dragging, folded, docked = true;

    internal MonitorWindow(bool reveal)
    {
        Title = "Antigravity Usage Monitor";
        Width = BarWidth;
        Height = BarHeight;
        MinWidth = 1;
        MinHeight = 1;
        WindowStyle = WindowStyle.None;
        ResizeMode = ResizeMode.NoResize;
        AllowsTransparency = true;
        Background = Brushes.Transparent;
        Opacity = 0;
        ShowInTaskbar = false;
        ShowActivated = false;
        FontFamily = UiFontFamily;
        UseLayoutRounding = true;
        SnapsToDevicePixels = true;
        TextOptions.SetTextFormattingMode(this, TextFormattingMode.Ideal);
        TextOptions.SetTextRenderingMode(this, TextRenderingMode.Grayscale);
        TextOptions.SetTextFormattingMode(panel, TextFormattingMode.Ideal);
        TextOptions.SetTextRenderingMode(panel, TextRenderingMode.Grayscale);
        Typography.SetNumeralAlignment(model, FontNumeralAlignment.Tabular);
        foldButton = IconButton("M8,4 L16,12 L8,20", () => Send("folded", true));
        restoreButton = IconButton("M16,4 L8,12 L16,20", () => Send("folded", false));
        restoreButton.Width = Double.NaN;
        restoreButton.Height = Double.NaN;
        BuildStrip();
        ApplyTheme(new Dictionary<string, object>());
        SourceInitialized += delegate { handle = new WindowInteropHelper(this).Handle; };
        Loaded += delegate { Start(reveal); };
        strip.SizeChanged += (sender, args) => FitIdentity(args.NewSize.Width);
        metricArea.SizeChanged += (sender, args) => FitMetrics(args.NewSize.Width);
        DpiChanged += delegate { Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(RefreshStripDpi)); };
        Closing += delegate(object sender, System.ComponentModel.CancelEventArgs e) {
            if (!stopping) { e.Cancel = true; Send("folded", true); }
        };
    }

    private void Start(bool reveal)
    {
        ThreadPool.QueueUserWorkItem(delegate {
            try {
                using (var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8)) {
                    string line;
                    while ((line = input.ReadLine()) != null) {
                        var message = Json.Decode(line);
                        Dispatcher.BeginInvoke(new Action(() => Receive(message)));
                    }
                }
            } catch (IOException) { }
            finally { Dispatcher.BeginInvoke(new Action(Stop)); }
        });
        var screen = Forms.Screen.FromHandle(handle).WorkingArea;
        bool dark = false;
        using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
            if (key != null) dark = Convert.ToInt32(key.GetValue("AppsUseLightTheme", 1)) == 0;
        Send(new { method = "ready", data = new { pid = Process.GetCurrentProcess().Id, scale = Scale(), reveal,
            locale = CultureInfo.CurrentUICulture.Name, systemDark = dark,
            workArea = new { x = screen.X, y = screen.Y, width = screen.Width, height = screen.Height } } });
    }

    private void Stop()
    {
        if (stopping) return;
        stopping = true;
        if (settingsPopup != null) settingsPopup.IsOpen = false;
        Close();
    }

    private void Receive(Dictionary<string, object> message)
    {
        var data = Json.Map(Json.Get(message, "data"));
        switch (Json.Text(message, "event")) {
            case "theme":
                labels = Json.Map(Json.Get(data, "labels"));
                ApplyTheme(Json.Map(Json.Get(data, "colors")));
                break;
            case "preferences": preferences = data; BuildMenu(); break;
            case "snapshot": latest = data; Render(); break;
            case "window": ApplyWindow(data); break;
            case "quit": Stop(); break;
        }
    }

    private void Send(string method, object value = null) { Send(new { method, value }); }

    private void Send(object value)
    {
        if (!stopping) try { output.WriteLine(Json.Encode(value)); } catch (IOException) { Stop(); }
    }

    internal void Reveal() { Send("show"); }

    private double Scale()
    {
        try { return GetDpiForWindow(handle) / 96.0; }
        catch (EntryPointNotFoundException) { return PresentationSource.FromVisual(this).CompositionTarget.TransformToDevice.M11; }
    }

    private void BuildStrip()
    {
        // Reserve the folding handle before measuring a long model on a narrow title bar.
        DockPanel.SetDock(foldButton, Dock.Right);
        strip.Children.Add(foldButton);
        identity.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        identity.ColumnDefinitions.Add(new ColumnDefinition());
        identity.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        identity.Children.Add(grip);
        var modelLabel = new ModelLabel(model);
        Grid.SetColumn(modelLabel, 1);
        identity.Children.Add(modelLabel);
        effortBadge.Child = new ModelLabel(effort);
        Grid.SetColumn(effortBadge, 2);
        identity.Children.Add(effortBadge);
        strip.Children.Add(identity);
        metrics.HorizontalAlignment = HorizontalAlignment.Center;
        metrics.VerticalAlignment = VerticalAlignment.Center;
        metricArea.Child = metrics;
        strip.Children.Add(metricArea);
        panel.Child = strip;
        Content = panel;
        panel.MouseEnter += delegate { UpdatePanelBorder(); };
        panel.MouseLeave += delegate { UpdatePanelBorder(); };
        panel.MouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e) {
            var item = e.OriginalSource as DependencyObject;
            while (item != null) {
                if (item is Button) return;
                item = item is Visual ? VisualTreeHelper.GetParent(item) : LogicalTreeHelper.GetParent(item);
            }
            if (folded) return;
            dragging = true;
            try { DragMove(); }
            finally {
                dragging = false;
                NativeRect bounds;
                if (GetWindowRect(handle, out bounds)) Send(new { method = "dragged", data = new {
                    scale = Scale(), bounds = new { x = bounds.Left, y = bounds.Top,
                        width = bounds.Right - bounds.Left, height = bounds.Bottom - bounds.Top }
                } });
            }
        };
    }

    private static FrameworkElement Glyph(string geometry, Brush brush, double width, double height)
    {
        var canvas = new Canvas { Width = 24, Height = 24 };
        canvas.Children.Add(new System.Windows.Shapes.Path { Data = Geometry.Parse(geometry), Stroke = brush, StrokeThickness = 1.6,
            StrokeLineJoin = PenLineJoin.Round, StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round });
        return new Viewbox { Width = width, Height = height, Stretch = Stretch.Uniform, Child = canvas,
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    }

    private Button IconButton(string geometry, Action action)
    {
        var button = new Button { Width = 22, Height = 24, Padding = new Thickness(2), BorderThickness = new Thickness(), Background = Brushes.Transparent, Content = Glyph(geometry, muted, 14, 14) };
        button.Template = FlatTemplate(true);
        button.MouseEnter += delegate { button.Background = soft; }; button.MouseLeave += delegate { button.Background = Brushes.Transparent; };
        button.Click += delegate { action(); }; return button;
    }

    private static ControlTemplate FlatTemplate(bool center, Type controlType = null)
    {
        var template = new ControlTemplate(controlType ?? typeof(Button));
        var border = new FrameworkElementFactory(typeof(Border)); border.SetValue(Border.CornerRadiusProperty, new CornerRadius(5));
        border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Control.BackgroundProperty));
        var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
        presenter.SetValue(HorizontalAlignmentProperty, center ? HorizontalAlignment.Center : HorizontalAlignment.Stretch);
        presenter.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
        border.AppendChild(presenter); template.VisualTree = border;
        return template;
    }

    private static Brush Color(Dictionary<string, object> colors, string name, string fallback)
    {
        string value = Json.Text(colors, name, fallback);
        if (value.Length == 0) value = fallback;
        if (value.Length == 9 && value[0] == '#')
            value = "#" + value.Substring(7, 2) + value.Substring(1, 6);
        return (Brush)new BrushConverter().ConvertFromString(value);
    }

    private static Brush SoftenBrush(Brush source, double opacity)
    {
        var softened = source.Clone();
        softened.Opacity = opacity;
        return softened;
    }

    private void UpdatePanelBorder()
    {
        if (!docked)
            panel.BorderBrush = panel.IsMouseOver ? line : stripLineHover;
        else
            panel.BorderBrush = panel.IsMouseOver ? stripLineHover : stripLine;
    }

    private void ApplyTheme(Dictionary<string, object> colors)
    {
        surface = Color(colors, "surface", "#f8f9fc");
        line = Color(colors, "line", "#dce1ea");
        bool hasCustomLine = colors != null && colors.ContainsKey("line");
        stripLine = colors != null && colors.ContainsKey("stripLine")
            ? Color(colors, "stripLine", "#21242b11")
            : (hasCustomLine ? SoftenBrush(line, 0.45) : Color(colors, "stripLine", "#21242b11"));
        stripLineHover = colors != null && colors.ContainsKey("stripLineHover")
            ? Color(colors, "stripLineHover", "#21242b26")
            : (hasCustomLine ? SoftenBrush(line, 0.85) : Color(colors, "stripLineHover", "#21242b26"));
        var fill = surface.Clone();
        fill.Opacity = 0.89;
        panel.Background = fill;
        UpdatePanelBorder();
        ink = Color(colors, "text", "#21242b");
        muted = Color(colors, "muted", "#525b6b");
        accent = Color(colors, "accentText", "#3459ac");
        soft = Color(colors, "accentSoft", "#edf2ff");
        model.Foreground = ink;
        effort.Foreground = accent;
        effortBadge.Background = soft;
        grip.Children.Clear();
        foreach (double x in new[] { 0.5, 4.0 }) foreach (double y in new[] { 2.0, 6.0, 10.0 }) {
            var dot = new Ellipse { Width = 1.4, Height = 1.4, Fill = muted };
            Canvas.SetLeft(dot, x);
            Canvas.SetTop(dot, y);
            grip.Children.Add(dot);
        }
        foreach (var button in new[] { foldButton, restoreButton }) {
            var canvas = (Canvas)((Viewbox)button.Content).Child;
            ((System.Windows.Shapes.Path)canvas.Children[0]).Stroke = muted;
        }
        foldButton.ToolTip = T("foldStrip", "Collapse bar");
        restoreButton.ToolTip = T("expandStrip", "Restore bar");
        AutomationProperties.SetName(foldButton, Convert.ToString(foldButton.ToolTip));
        AutomationProperties.SetName(restoreButton, Convert.ToString(restoreButton.ToolTip));
        BuildMenu();
        Render();
    }

    private string T(string name, string fallback) { return Json.Text(labels, name, fallback); }

    private void BuildMenu()
    {
        var menu = new ContextMenu { FontFamily = FontFamily };
        TextOptions.SetTextFormattingMode(menu, TextFormattingMode.Ideal);
        TextOptions.SetTextRenderingMode(menu, TextRenderingMode.Grayscale);
        Action<string, Action> add = (label, action) => {
            var item = new MenuItem { Header = label };
            item.Click += delegate { action(); };
            menu.Items.Add(item);
        };
        add(T("showStrip", "Show usage bar"), Reveal);
        if (HasPreferences) add(T("customizeStrip", "Customize usage bar"), () =>
            Dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(EditStrip)));
        add(T("dockTitlebar", "Center in the Antigravity title bar"), () => Send("docked", true));
        if (docked) add(T("detach", "Detach"), () => Send("docked", false));
        add(T("refresh", "Refresh"), () => Send("refresh"));
        menu.Items.Add(new Separator());
        add(T("quit", "Quit"), () => Send("quit"));
        panel.ContextMenu = menu;
    }

    private void Render()
    {
        if (latest == null || folded) return;
        model.Text = Json.Text(latest, "title");
        model.ToolTip = model.Text;
        effort.Text = Json.Text(latest, "effort");
        FitIdentity(strip.ActualWidth > 0 ? strip.ActualWidth : BarWidth);
        metrics.Children.Clear();
        metricWidths.Clear();
        var measure = new Size(Double.PositiveInfinity, BarHeight);
        var values = Json.Get(latest, "metrics") as IEnumerable;
        foreach (var item in (values ?? new object[0]).Cast<object>().Select(Json.Map)) {
            var metric = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(4, 0, 4, 0),
                ToolTip = Json.Text(item, "description") };
            string label = Json.Text(item, "label");
            if (label.Length > 0) metric.Children.Add(new TextBlock { Text = label, FontSize = 10.5, Foreground = muted,
                Margin = new Thickness(0, 0, 3, 0), VerticalAlignment = VerticalAlignment.Center });
            string kind = Json.Text(item, "kind");
            var valueText = new TextBlock { Text = Json.Text(item, "value"), FontSize = 11.5, FontWeight = FontWeights.SemiBold,
                Foreground = kind == "cache" || kind == "turnCache" ? accent : ink, VerticalAlignment = VerticalAlignment.Center };
            Typography.SetNumeralAlignment(valueText, FontNumeralAlignment.Tabular);
            metric.Children.Add(valueText);
            metrics.Children.Add(metric);
            metric.Measure(measure);
            metricWidths.Add(metric.DesiredSize.Width);
        }
        FitMetrics(metricArea.ActualWidth);
    }

    private void FitIdentity(double width)
    {
        effortBadge.Visibility = width - foldButton.Width >= 100 && effort.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void RefreshStripDpi()
    {
        // Moving between displays can change glyph widths without changing the logical window size.
        model.InvalidateMeasure();
        effort.InvalidateMeasure();
        identity.InvalidateMeasure();
        Render();
    }

    private void FitMetrics(double remaining)
    {
        if (folded) return;
        for (int i = 0; i < metricWidths.Count; i++) {
            double measured = metricWidths[i];
            bool fits = measured > 0 && measured <= remaining;
            metrics.Children[i].Visibility = fits ? Visibility.Visible : Visibility.Collapsed;
            remaining = fits ? remaining - measured : 0;
        }
    }

    private void ApplyWindow(Dictionary<string, object> data)
    {
        bool wasFolded = folded;
        bool wasDocked = docked;
        folded = Json.Flag(data, "folded");
        docked = Json.Flag(data, "docked");
        if (settingsPopup != null && (wasFolded != folded || !Json.Flag(data, "visible"))) settingsPopup.IsOpen = false;
        if (wasFolded != folded) panel.Child = folded ? (UIElement)restoreButton : strip;
        if (!dragging) {
            var bounds = Json.Map(Json.Get(data, "bounds"));
            SetWindowPos(handle, Json.Flag(data, "topmost") ? new IntPtr(-1) : new IntPtr(-2),
                (int)Json.Number(bounds, "x"), (int)Json.Number(bounds, "y"),
                (int)Json.Number(bounds, "width", BarWidth), (int)Json.Number(bounds, "height", BarHeight), 0x0010);
        }
        if (Json.Flag(data, "visible")) { if (!IsVisible) Show(); Opacity = 1; }
        else if (IsVisible && !dragging) Hide();
        if (wasDocked != docked || wasFolded != folded) UpdatePanelBorder();
        if (wasDocked != docked) BuildMenu();
        if (wasFolded && !folded) Render();
    }

    private sealed class ModelLabel : Decorator
    {
        internal ModelLabel(TextBlock label) { Child = label; }

        protected override Size ArrangeOverride(Size size)
        {
            // Center the painted glyphs, including descenders such as the g in High.
            var text = (TextBlock)Child;
            var face = new Typeface(text.FontFamily, text.FontStyle, text.FontWeight, text.FontStretch);
            double scale = VisualTreeHelper.GetDpi(this).DpiScaleY;
            var glyphs = new FormattedText(text.Text, CultureInfo.CurrentUICulture, text.FlowDirection, face,
                text.FontSize, text.Foreground, null, TextOptions.GetTextFormattingMode(text), scale);
            double center = text.BaselineOffset - glyphs.Baseline + glyphs.Height + glyphs.OverhangAfter - glyphs.Extent / 2;
            double top = Math.Round((size.Height / 2 - center) * scale) / scale;
            text.Arrange(new Rect(0, top, size.Width, text.DesiredSize.Height));
            return size;
        }
    }
}
