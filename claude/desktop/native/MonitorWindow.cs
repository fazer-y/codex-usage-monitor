using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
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
using System.Windows.Controls.Primitives;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;
using Forms = System.Windows.Forms;

internal sealed partial class MonitorWindow : Window
{
    private const int BarWidth = 340;
    private const int BarHeight = 34;
    private static readonly FontFamily UiFontFamily = new FontFamily("Anthropic Sans, Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI");

    [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out NativeRect rect);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);

    private readonly StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    private readonly Border panel = new Border { CornerRadius = new CornerRadius(7), BorderThickness = new Thickness(1), Margin = new Thickness(1) };
    private readonly DockPanel strip = new DockPanel { Margin = new Thickness(5, 0, 3, 0), ClipToBounds = true };
    private readonly Canvas grip = new Canvas { Width = 7, Height = 13, Margin = new Thickness(0, 0, 4, 0) };
    private readonly Ellipse statusDot = new Ellipse { Width = 5, Height = 5, Margin = new Thickness(0, 0, 5, 0), VerticalAlignment = VerticalAlignment.Center };
    private readonly Grid identity = new Grid { Height = 16, VerticalAlignment = VerticalAlignment.Center, ClipToBounds = true };
    private readonly TextBlock model = new TextBlock { FontSize = 12, TextTrimming = TextTrimming.CharacterEllipsis };
    private readonly TextBlock effort = new TextBlock { FontSize = 10 };
    private readonly ModelLabel modelLabel;
    private readonly ModelLabel effortLabel;
    private readonly Border effortBadge = new Border { Margin = new Thickness(5, 0, 3, 0), Padding = new Thickness(4, 0, 4, 0), CornerRadius = new CornerRadius(4), Visibility = Visibility.Collapsed };
    private readonly Border metricArea = new Border { ClipToBounds = true };
    private readonly StackPanel metrics = new StackPanel { Orientation = Orientation.Horizontal };
    private readonly List<double> metricWidths = new List<double>();
    private readonly StackPanel actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
    private readonly Button detailsButton, foldButton, restoreButton;
    private Popup detailsPopup;
    private DetailsCard activeDetailsCard;
    private Brush surface, line, stripLine, stripLineHover, ink, muted, accent, soft;
    private Dictionary<string, object> labels = new Dictionary<string, object>();
    private Dictionary<string, object> latest;
    private IntPtr handle;
    private bool stopping, dragging, folded, docked = true;

    internal MonitorWindow(bool reveal)
    {
        Title = "Claude Usage Monitor";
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

        detailsButton = IconButton("M6,9 L12,15 L18,9", ToggleDetails);
        detailsButton.Width = 20;
        foldButton = IconButton("M8,4 L16,12 L8,20", delegate { Send("folded", true); });
        foldButton.Width = 20;
        restoreButton = IconButton("M16,4 L8,12 L16,20", delegate { Send("folded", false); });
        restoreButton.Width = Double.NaN;
        restoreButton.Height = Double.NaN;
        modelLabel = new ModelLabel(model);
        effortLabel = new ModelLabel(effort);

        BuildStrip();
        ApplyTheme(new Dictionary<string, object>());

        SourceInitialized += delegate { handle = new WindowInteropHelper(this).Handle; };
        Loaded += delegate { Start(reveal); };
        strip.SizeChanged += delegate(object sender, SizeChangedEventArgs args) { FitIdentity(args.NewSize.Width); };
        metricArea.SizeChanged += delegate(object sender, SizeChangedEventArgs args) { FitMetrics(args.NewSize.Width); };
        DpiChanged += delegate { Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(RefreshStripDpi)); };
        Closing += delegate(object sender, CancelEventArgs e)
        {
            if (!stopping) { e.Cancel = true; Send("folded", true); }
        };
    }

    private void Start(bool reveal)
    {
        ThreadPool.QueueUserWorkItem(delegate
        {
            try
            {
                using (var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8))
                {
                    string lineText;
                    while ((lineText = input.ReadLine()) != null)
                    {
                        var message = Json.Decode(lineText);
                        Dispatcher.BeginInvoke(new Action(delegate { Receive(message); }));
                    }
                }
            }
            catch (IOException) { }
            finally
            {
                Dispatcher.BeginInvoke(new Action(Stop));
            }
        });

        var screen = Forms.Screen.FromHandle(handle).WorkingArea;
        bool dark = false;
        using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
        {
            if (key != null) dark = Convert.ToInt32(key.GetValue("AppsUseLightTheme", 1)) == 0;
        }
        Send(new
        {
            method = "ready",
            data = new
            {
                pid = Process.GetCurrentProcess().Id,
                scale = Scale(),
                reveal = reveal,
                locale = CultureInfo.CurrentUICulture.Name,
                systemDark = dark,
                workArea = new { x = screen.X, y = screen.Y, width = screen.Width, height = screen.Height }
            }
        });
    }

    private void Stop()
    {
        if (stopping) return;
        stopping = true;
        ClosePopups();
        Close();
    }

    private void ClosePopups()
    {
        if (settingsPopup != null) settingsPopup.IsOpen = false;
        if (detailsPopup != null) detailsPopup.IsOpen = false;
    }

    private void Receive(Dictionary<string, object> message)
    {
        if (message == null) return;
        var data = Json.Map(Json.Get(message, "data"));
        switch (Json.Text(message, "event"))
        {
            case "theme":
                labels = Json.Map(Json.Get(data, "labels"));
                ApplyTheme(Json.Map(Json.Get(data, "colors")));
                break;
            case "preferences":
                preferences = data;
                BuildMenu();
                break;
            case "snapshot":
                latest = data;
                Render();
                if (activeDetailsCard != null && detailsPopup != null && detailsPopup.IsOpen)
                {
                    activeDetailsCard.Update(Json.Map(Json.Get(latest, "details")));
                }
                break;
            case "window":
                ApplyWindow(data);
                break;
            case "quit":
                Stop();
                break;
        }
    }

    private void Send(string method, object value = null)
    {
        Send(new { method = method, value = value });
    }

    private void Send(object value)
    {
        if (!stopping)
        {
            try { output.WriteLine(Json.Encode(value)); }
            catch (IOException) { Stop(); }
        }
    }

    internal void Reveal()
    {
        Send("show");
    }

    private double Scale()
    {
        try { return GetDpiForWindow(handle) / 96.0; }
        catch (EntryPointNotFoundException)
        {
            var source = PresentationSource.FromVisual(this);
            return source != null && source.CompositionTarget != null ? source.CompositionTarget.TransformToDevice.M11 : 1.0;
        }
    }

    private void BuildStrip()
    {
        // Reserve action buttons before measuring model & metrics so narrow titlebars never clip controls.
        actions.Children.Add(detailsButton);
        actions.Children.Add(foldButton);
        DockPanel.SetDock(actions, Dock.Right);
        strip.Children.Add(actions);

        identity.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        identity.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        identity.ColumnDefinitions.Add(new ColumnDefinition());
        identity.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        identity.Children.Add(grip);
        Grid.SetColumn(statusDot, 1);
        identity.Children.Add(statusDot);
        Grid.SetColumn(modelLabel, 2);
        identity.Children.Add(modelLabel);
        effortBadge.Child = effortLabel;
        Grid.SetColumn(effortBadge, 3);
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

        panel.MouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e)
        {
            var item = e.OriginalSource as DependencyObject;
            while (item != null)
            {
                if (item is Button) return;
                item = item is Visual ? VisualTreeHelper.GetParent(item) : LogicalTreeHelper.GetParent(item);
            }
            if (folded) return;
            ClosePopups();
            dragging = true;
            try { DragMove(); }
            finally
            {
                dragging = false;
                NativeRect bounds;
                if (GetWindowRect(handle, out bounds))
                {
                    Send(new
                    {
                        method = "dragged",
                        data = new
                        {
                            scale = Scale(),
                            bounds = new
                            {
                                x = bounds.Left,
                                y = bounds.Top,
                                width = bounds.Right - bounds.Left,
                                height = bounds.Bottom - bounds.Top
                            }
                        }
                    });
                }
            }
        };
    }

    private static FrameworkElement Glyph(string geometry, Brush brush, double width, double height)
    {
        var canvas = new Canvas { Width = 24, Height = 24 };
        canvas.Children.Add(new System.Windows.Shapes.Path
        {
            Data = Geometry.Parse(geometry),
            Stroke = brush,
            StrokeThickness = 1.6,
            StrokeLineJoin = PenLineJoin.Round,
            StrokeStartLineCap = PenLineCap.Round,
            StrokeEndLineCap = PenLineCap.Round
        });
        return new Viewbox
        {
            Width = width,
            Height = height,
            Stretch = Stretch.Uniform,
            Child = canvas,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center
        };
    }

    private Button IconButton(string geometry, Action action)
    {
        var button = new Button
        {
            Width = 22,
            Height = 24,
            Padding = new Thickness(2),
            BorderThickness = new Thickness(),
            Background = Brushes.Transparent,
            Content = Glyph(geometry, muted, 13, 13),
            Cursor = Cursors.Hand
        };
        button.Template = FlatTemplate(true);
        button.MouseEnter += delegate { button.Background = soft; };
        button.MouseLeave += delegate { button.Background = Brushes.Transparent; };
        button.Click += delegate { action(); };
        return button;
    }

    private static ControlTemplate FlatTemplate(bool center, Type controlType = null)
    {
        var template = new ControlTemplate(controlType ?? typeof(Button));
        var border = new FrameworkElementFactory(typeof(Border));
        border.SetValue(Border.CornerRadiusProperty, new CornerRadius(5));
        border.SetValue(Border.BackgroundProperty, new TemplateBindingExtension(Control.BackgroundProperty));
        var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
        presenter.SetValue(HorizontalAlignmentProperty, center ? HorizontalAlignment.Center : HorizontalAlignment.Stretch);
        presenter.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
        border.AppendChild(presenter);
        template.VisualTree = border;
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
        bool popupOpen = detailsPopup != null && detailsPopup.IsOpen;
        if (!docked)
            panel.BorderBrush = panel.IsMouseOver || popupOpen ? line : stripLineHover;
        else
            panel.BorderBrush = panel.IsMouseOver || popupOpen ? stripLineHover : stripLine;
    }

    private void ApplyTheme(Dictionary<string, object> colors)
    {
        surface = Color(colors, "surface", "#ffffff");
        line = Color(colors, "line", "#e6e4de");
        bool hasCustomLine = colors != null && colors.ContainsKey("line");
        stripLine = colors != null && colors.ContainsKey("stripLine")
            ? Color(colors, "stripLine", "#1f1e1b11")
            : (hasCustomLine ? SoftenBrush(line, 0.45) : Color(colors, "stripLine", "#1f1e1b11"));
        stripLineHover = colors != null && colors.ContainsKey("stripLineHover")
            ? Color(colors, "stripLineHover", "#1f1e1b26")
            : (hasCustomLine ? SoftenBrush(line, 0.85) : Color(colors, "stripLineHover", "#1f1e1b26"));
        var fill = surface.Clone();
        fill.Opacity = 0.91;
        panel.Background = fill;
        UpdatePanelBorder();
        ink = Color(colors, "text", "#1f1e1b");
        muted = Color(colors, "muted", "#6b675f");
        accent = Color(colors, "accentText", "#c25731");
        soft = Color(colors, "accentSoft", "#faf0eb");
        model.Foreground = ink;
        effort.Foreground = accent;
        effortBadge.Background = soft;
        statusDot.Fill = accent;

        grip.Children.Clear();
        foreach (double x in new[] { 0.5, 4.0 })
        {
            foreach (double y in new[] { 2.0, 6.0, 10.0 })
            {
                var dot = new Ellipse { Width = 1.4, Height = 1.4, Fill = muted };
                Canvas.SetLeft(dot, x);
                Canvas.SetTop(dot, y);
                grip.Children.Add(dot);
            }
        }

        foreach (var button in new[] { detailsButton, foldButton, restoreButton })
        {
            var canvas = (Canvas)((Viewbox)button.Content).Child;
            ((System.Windows.Shapes.Path)canvas.Children[0]).Stroke = muted;
        }

        detailsButton.ToolTip = T("showDetails", "Show details");
        foldButton.ToolTip = T("foldStrip", "Fold bar");
        restoreButton.ToolTip = T("expandStrip", "Restore bar");
        AutomationProperties.SetName(detailsButton, Convert.ToString(detailsButton.ToolTip));
        AutomationProperties.SetName(foldButton, Convert.ToString(foldButton.ToolTip));
        AutomationProperties.SetName(restoreButton, Convert.ToString(restoreButton.ToolTip));

        BuildMenu();
        Render();
    }

    private string T(string name, string fallback)
    {
        string value = Json.Text(labels, name, fallback);
        return String.IsNullOrEmpty(value) ? fallback : value;
    }

    private void BuildMenu()
    {
        var menu = new ContextMenu { FontFamily = FontFamily };
        TextOptions.SetTextFormattingMode(menu, TextFormattingMode.Ideal);
        TextOptions.SetTextRenderingMode(menu, TextRenderingMode.Grayscale);
        Action<string, Action> add = delegate(string label, Action action)
        {
            var item = new MenuItem { Header = label };
            item.Click += delegate { action(); };
            menu.Items.Add(item);
        };
        if (folded) add(T("showStrip", "Show usage bar"), Reveal);
        add(detailsPopup != null && detailsPopup.IsOpen ? T("hideDetails", "Hide details") : T("showDetails", "Show details"),
            delegate { Dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(ToggleDetails)); });
        if (HasPreferences) add(T("customizeStrip", "Customize strip"),
            delegate { Dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(EditStrip)); });
        add(T("openTerminal", "Open Unified Terminal"), delegate { Send("openTerminal"); });
        menu.Items.Add(new Separator());
        add(T("dockTitlebar", "Center in Claude titlebar"), delegate { Send("docked", true); });
        if (docked) add(T("detach", "Unpin (detach)"), delegate { Send("docked", false); });
        add(folded ? T("expandStrip", "Restore bar") : T("foldStrip", "Fold bar"), delegate { Send("folded", !folded); });
        add(T("refresh", "Refresh"), delegate { Send("refresh"); });
        menu.Items.Add(new Separator());
        add(T("quit", "Quit"), delegate { Send("quit"); });
        panel.ContextMenu = menu;
    }

    private void ToggleDetails()
    {
        if (detailsPopup != null)
        {
            detailsPopup.IsOpen = false;
            return;
        }
        if (folded || !IsVisible) return;
        if (settingsPopup != null) settingsPopup.IsOpen = false;

        var anchor = (FrameworkElement)strip;
        var work = Forms.Screen.FromHandle(handle).WorkingArea;
        double scale = Math.Max(1, Scale());
        bool below = anchor.PointToScreen(new Point(0, anchor.ActualHeight / 2)).Y < work.Top + work.Height / 2.0;

        var popup = new Popup
        {
            PlacementTarget = anchor,
            Placement = below ? PlacementMode.Bottom : PlacementMode.Top,
            AllowsTransparency = true,
            StaysOpen = false,
            PopupAnimation = PopupAnimation.Fade
        };

        var detailsData = latest != null ? Json.Map(Json.Get(latest, "details")) : new Dictionary<string, object>();
        var card = new DetailsCard(this, detailsData);
        card.Width = Math.Min(376, Math.Max(220, work.Width / scale - 12));
        card.MaxHeight = Math.Min(540, work.Height / scale * 0.72);
        popup.HorizontalOffset = Math.Max(0, anchor.ActualWidth - card.Width);
        popup.VerticalOffset = below ? 4 : -4;
        popup.Child = card;
        popup.Opened += delegate
        {
            UpdateDetailsChevron(true);
            UpdatePanelBorder();
            BuildMenu();
        };
        popup.Closed += delegate
        {
            detailsPopup = null;
            activeDetailsCard = null;
            UpdateDetailsChevron(false);
            UpdatePanelBorder();
            BuildMenu();
        };
        detailsPopup = popup;
        activeDetailsCard = card;
        popup.IsOpen = true;
    }

    private void UpdateDetailsChevron(bool open)
    {
        var view = detailsButton.Content as FrameworkElement;
        if (view == null) return;
        view.RenderTransformOrigin = new Point(0.5, 0.5);
        view.RenderTransform = new RotateTransform(open ? 180 : 0);
        detailsButton.ToolTip = open ? T("hideDetails", "Hide details") : T("showDetails", "Show details");
        AutomationProperties.SetName(detailsButton, Convert.ToString(detailsButton.ToolTip));
    }

    private void Render()
    {
        if (latest == null || folded) return;
        string status = Json.Text(latest, "status");
        statusDot.Fill = status == "ready" || status == "quota" ? accent : muted;
        model.Text = Json.Text(latest, "title");
        string rawModel = Json.Text(latest, "rawModel");
        model.ToolTip = rawModel.Length > 0 && rawModel != model.Text ? model.Text + " (" + rawModel + ")" : model.Text;
        effort.Text = Json.Text(latest, "effort");
        FitIdentity(strip.ActualWidth > 0 ? strip.ActualWidth : BarWidth);

        metrics.Children.Clear();
        metricWidths.Clear();
        var measure = new Size(Double.PositiveInfinity, BarHeight);
        var values = Json.Get(latest, "metrics") as IEnumerable;
        foreach (var item in (values ?? new object[0]).Cast<object>().Select(Json.Map))
        {
            var metric = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                Margin = new Thickness(4, 0, 4, 0),
                ToolTip = Json.Text(item, "description")
            };
            string label = Json.Text(item, "label");
            if (label.Length > 0)
            {
                metric.Children.Add(new TextBlock
                {
                    Text = label,
                    FontSize = 11,
                    Foreground = muted,
                    Margin = new Thickness(0, 0, 3, 0),
                    VerticalAlignment = VerticalAlignment.Center
                });
            }
            string kind = Json.Text(item, "kind");
            bool highlight = kind == "quota5h" || kind == "quota7d" || kind == "cache" || kind == "turnCache";
            var valueText = new TextBlock
            {
                Text = Json.Text(item, "value"),
                FontSize = 11.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = highlight ? accent : ink,
                VerticalAlignment = VerticalAlignment.Center
            };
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
        double controlsWidth = detailsButton.Width + foldButton.Width;
        effortBadge.Visibility = width - controlsWidth >= 110 && effort.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private void RefreshStripDpi()
    {
        // Moving between displays can change glyph widths and baselines without changing the logical window size.
        model.InvalidateMeasure();
        modelLabel.InvalidateMeasure();
        modelLabel.InvalidateArrange();
        effort.InvalidateMeasure();
        effortLabel.InvalidateMeasure();
        effortLabel.InvalidateArrange();
        identity.InvalidateMeasure();
        identity.InvalidateArrange();
        Render();
    }

    private void FitMetrics(double remaining)
    {
        if (folded) return;
        for (int i = 0; i < metricWidths.Count; i++)
        {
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
        if (wasFolded != folded || !Json.Flag(data, "visible")) ClosePopups();
        if (wasFolded != folded) panel.Child = folded ? (UIElement)restoreButton : strip;
        if (!dragging)
        {
            var bounds = Json.Map(Json.Get(data, "bounds"));
            SetWindowPos(handle, Json.Flag(data, "topmost") ? new IntPtr(-1) : new IntPtr(-2),
                (int)Json.Number(bounds, "x"), (int)Json.Number(bounds, "y"),
                (int)Json.Number(bounds, "width", BarWidth), (int)Json.Number(bounds, "height", BarHeight), 0x0010);
        }
        if (Json.Flag(data, "visible"))
        {
            if (!IsVisible) Show();
            Opacity = 1;
        }
        else if (IsVisible && !dragging)
        {
            Hide();
        }
        if (wasDocked != docked || wasFolded != folded)
        {
            UpdatePanelBorder();
            BuildMenu();
        }
        if (wasFolded && !folded) Render();
    }

    internal sealed class DetailsCard : Border
    {
        private readonly MonitorWindow owner;
        private readonly TextBlock titleText = new TextBlock { FontSize = 14, FontWeight = FontWeights.SemiBold, TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center };
        private readonly TextBlock subtitleText = new TextBlock { FontSize = 12, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 4, 0, 0) };
        private readonly TextBlock modelPillText = new TextBlock { FontSize = 11, FontWeight = FontWeights.SemiBold };
        private readonly Border modelPill = new Border { CornerRadius = new CornerRadius(5), Padding = new Thickness(7, 2, 7, 2), Margin = new Thickness(0, 6, 0, 0), HorizontalAlignment = HorizontalAlignment.Left };
        private readonly StackPanel sections = new StackPanel { Margin = new Thickness(0, 2, 0, 4) };
        private readonly ScrollViewer viewport;

        internal DetailsCard(MonitorWindow owner, Dictionary<string, object> details)
        {
            this.owner = owner;
            Resources["MonitorScrollThumb"] = owner.muted;
            TextElement.SetFontFamily(this, owner.FontFamily);
            TextElement.SetFontSize(this, owner.FontSize);
            Background = owner.surface;
            BorderBrush = owner.line;
            BorderThickness = new Thickness(1);
            CornerRadius = new CornerRadius(10);
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Ideal);
            TextOptions.SetTextRenderingMode(this, TextRenderingMode.Grayscale);
            Typography.SetNumeralAlignment(modelPillText, FontNumeralAlignment.Tabular);

            var root = new DockPanel();
            var header = new StackPanel { Margin = new Thickness(15, 13, 12, 10) };
            var titleRow = new DockPanel();
            var quickActions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            var terminalBtn = owner.IconButton("M4,6 L10,12 L4,18 M12,18 L20,18", delegate
            {
                if (owner.detailsPopup != null) owner.detailsPopup.IsOpen = false;
                owner.Send("openTerminal");
            });
            terminalBtn.Name = "OpenTerminal";
            terminalBtn.ToolTip = owner.T("openTerminal", "Open Unified Terminal");
            AutomationProperties.SetName(terminalBtn, Convert.ToString(terminalBtn.ToolTip));

            var editBtn = owner.IconButton("M4,7 H8 M12,7 H20 M4,17 H12 M16,17 H20", delegate
            {
                if (owner.detailsPopup != null) owner.detailsPopup.IsOpen = false;
                owner.Dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(owner.EditStrip));
            });
            editBtn.Name = "CustomizeStrip";
            editBtn.ToolTip = owner.T("customizeStrip", "Customize strip");
            AutomationProperties.SetName(editBtn, Convert.ToString(editBtn.ToolTip));

            var refreshBtn = owner.IconButton("M20,12 A8,8 0 1 1 17.6,6.4 L20,8 M20,4 L20,8 L16,8", delegate
            {
                owner.Send("refresh");
            });
            refreshBtn.Name = "RefreshDetails";
            refreshBtn.ToolTip = owner.T("refresh", "Refresh");
            AutomationProperties.SetName(refreshBtn, Convert.ToString(refreshBtn.ToolTip));

            quickActions.Children.Add(terminalBtn);
            quickActions.Children.Add(editBtn);
            quickActions.Children.Add(refreshBtn);
            DockPanel.SetDock(quickActions, Dock.Right);
            titleRow.Children.Add(quickActions);

            titleText.Foreground = owner.ink;
            titleRow.Children.Add(titleText);
            header.Children.Add(titleRow);

            subtitleText.Foreground = owner.muted;
            header.Children.Add(subtitleText);

            modelPillText.Foreground = owner.accent;
            modelPill.Background = owner.soft;
            modelPill.Child = modelPillText;
            header.Children.Add(modelPill);

            DockPanel.SetDock(header, Dock.Top);
            root.Children.Add(header);

            viewport = CreateScroller(sections);
            var bodyFrame = new Border
            {
                BorderBrush = owner.line,
                BorderThickness = new Thickness(0, 1, 0, 0),
                Padding = new Thickness(15, 8, 6, 12),
                Child = viewport
            };
            root.Children.Add(bodyFrame);
            Child = root;

            PreviewKeyDown += delegate(object sender, KeyEventArgs e)
            {
                if (e.Key == Key.Escape && owner.detailsPopup != null)
                {
                    e.Handled = true;
                    owner.detailsPopup.IsOpen = false;
                }
            };

            Update(details);
        }

        internal void Update(Dictionary<string, object> details)
        {
            var data = details ?? new Dictionary<string, object>();
            titleText.Text = Json.Text(data, "conversationTitle", owner.T("planQuotaTitle", "Claude Plan Quota"));
            titleText.ToolTip = titleText.Text;

            string sub = Json.Text(data, "subtitle");
            subtitleText.Text = sub;
            subtitleText.Visibility = sub.Length > 0 ? Visibility.Visible : Visibility.Collapsed;

            string modelName = Json.Text(data, "model");
            string effortName = Json.Text(data, "effort");
            if (modelName.Length > 0)
            {
                modelPillText.Text = effortName.Length > 0 ? modelName + " · " + effortName : modelName;
                modelPill.Visibility = Visibility.Visible;
            }
            else
            {
                modelPill.Visibility = Visibility.Collapsed;
            }

            sections.Children.Clear();
            var groups = Json.Get(data, "groups") as IEnumerable;
            int groupIndex = 0;
            if (groups != null)
            {
                foreach (object entry in groups)
                {
                    var group = Json.Map(entry);
                    var rows = Json.Get(group, "rows") as IEnumerable;
                    if (rows == null) continue;

                    var groupPanel = new StackPanel { Margin = new Thickness(0, groupIndex == 0 ? 2 : 10, 4, 2) };
                    groupPanel.Children.Add(new TextBlock
                    {
                        Text = Json.Text(group, "title"),
                        FontSize = 11,
                        FontWeight = FontWeights.SemiBold,
                        Foreground = owner.accent,
                        Margin = new Thickness(0, 0, 0, 4)
                    });

                    foreach (object rawRow in rows)
                    {
                        var pair = (rawRow as IEnumerable);
                        if (pair == null) continue;
                        var cells = pair.Cast<object>().Select(delegate(object v) { return v == null ? "" : Convert.ToString(v); }).ToArray();
                        if (cells.Length < 2) continue;

                        var rowGrid = new Grid { Margin = new Thickness(0, 2, 0, 2) };
                        rowGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                        rowGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                        var keyText = new TextBlock
                        {
                            Text = cells[0],
                            FontSize = 12,
                            Foreground = owner.muted,
                            TextTrimming = TextTrimming.CharacterEllipsis,
                            Margin = new Thickness(0, 0, 12, 0)
                        };
                        var valText = new TextBlock
                        {
                            Text = cells[1],
                            FontSize = 12,
                            FontWeight = FontWeights.SemiBold,
                            Foreground = owner.ink,
                            HorizontalAlignment = HorizontalAlignment.Right
                        };
                        Typography.SetNumeralAlignment(valText, FontNumeralAlignment.Tabular);
                        Grid.SetColumn(valText, 1);
                        rowGrid.Children.Add(keyText);
                        rowGrid.Children.Add(valText);
                        groupPanel.Children.Add(rowGrid);
                    }
                    sections.Children.Add(groupPanel);
                    groupIndex++;
                }
            }

            if (sections.Children.Count == 0)
            {
                sections.Children.Add(new TextBlock
                {
                    Text = owner.T("noLocalOrQuota", "Start a Claude Code/Cowork session or wait for plan quota sync."),
                    FontSize = 12,
                    Foreground = owner.muted,
                    TextWrapping = TextWrapping.Wrap,
                    Margin = new Thickness(0, 6, 4, 4)
                });
            }
        }
    }

    private sealed class ModelLabel : Decorator
    {
        internal ModelLabel(TextBlock label) { Child = label; }

        protected override Size ArrangeOverride(Size size)
        {
            // Center the painted glyphs, including descenders, across all monitor DPIs.
            var text = (TextBlock)Child;
            var face = new Typeface(text.FontFamily, text.FontStyle, text.FontWeight, text.FontStretch);
            double scale = VisualTreeHelper.GetDpi(this).DpiScaleY;
            var glyphs = new FormattedText(text.Text, CultureInfo.CurrentUICulture, text.FlowDirection, face,
                text.FontSize, text.Foreground, null, TextOptions.GetTextFormattingMode(text), scale);
            Rect ink = glyphs.BuildGeometry(new Point(0, 0)).Bounds;
            double center = ink.IsEmpty
                ? text.BaselineOffset - face.CapsHeight * text.FontSize / 2
                : text.BaselineOffset - glyphs.Baseline + ink.Top + ink.Height / 2;
            double top = Math.Round((size.Height / 2 - center) * scale, MidpointRounding.AwayFromZero) / scale;
            text.Arrange(new Rect(0, top, size.Width, text.DesiredSize.Height));
            return size;
        }
    }
}
