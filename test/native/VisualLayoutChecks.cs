using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Imaging;

internal static class VisualLayoutChecks
{
    private static IEnumerable<T> Descendants<T>(DependencyObject root) where T : DependencyObject
    {
        foreach (var child in LogicalTreeHelper.GetChildren(root).OfType<DependencyObject>()) {
            if (child is T) yield return (T)child;
            foreach (var nested in Descendants<T>(child)) yield return nested;
        }
    }

    private static void CheckStripEditor(MonitorWindow owner)
    {
        var preferences = Json.Decode(Json.Encode(new {
            items = new[] {
                new { kind = "quota5h", label = "5h left", enabled = true, defaultEnabled = false },
                new { kind = "speed", label = "Speed", enabled = false, defaultEnabled = true },
                new { kind = "cache", label = "Cache", enabled = true, defaultEnabled = true },
            },
            defaultOrder = new[] { "speed", "cache", "quota5h" }
        }));
        var samples = Json.Decode(Json.Encode(new { speed = "50 token/s", cache = "90%", quota5h = "45%" }));
        var results = new List<object>();
        Func<MonitorWindow.StripEditor> open = () => new MonitorWindow.StripEditor(owner, preferences, samples, results.Add);
        var editor = open();
        Func<CheckBox[]> toggles = () => Descendants<CheckBox>(editor).ToArray();
        Func<string, int, Button> button = (name, index) => Descendants<Button>(editor).Where(b => b.Name == name).ElementAt(index);
        Action<ButtonBase> click = control => {
            if (!control.IsEnabled) throw new Exception("Unexpected disabled editor control " + control.Name);
            // A routed Click alone does not perform ToggleButton.OnToggle.
            var toggle = control as CheckBox;
            if (toggle != null) toggle.IsChecked = toggle.IsChecked != true;
            control.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        };
        Func<string> draft = () => string.Join(",", toggles().Select(t => (string)t.Tag + (t.IsChecked == true ? "+" : "-")));
        if (draft() != "quota5h+,speed-,cache+" || button("MoveUp", 0).IsEnabled || button("MoveDown", 2).IsEnabled)
            throw new Exception("Initial strip fields or reorder boundaries changed.");
        click(toggles()[1]);
        if (draft() != "quota5h+,speed+,cache+" || !button("Apply", 0).IsEnabled)
            throw new Exception("Selecting every strip field failed.");
        foreach (var toggle in toggles()) click(toggle);
        if (button("Apply", 0).IsEnabled) throw new Exception("Empty strip could be applied.");
        button("Apply", 0).RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        if (results.Count != 0) throw new Exception("Empty strip was committed by a command.");
        click(toggles()[2]);
        click(button("MoveUp", 2));
        click(button("MoveDown", 0));
        if (draft() != "cache+,quota5h-,speed-" || results.Count != 0)
            throw new Exception("Reordering lost a selection or committed a draft.");
        click(button("Apply", 0));
        var expected = new[] { new { kind = "cache", enabled = true }, new { kind = "quota5h", enabled = false },
            new { kind = "speed", enabled = false } };
        if (results.Count != 1 || Json.Encode(results[0]) != Json.Encode(expected))
            throw new Exception("Apply did not send all strip fields in draft order.");

        editor = open();
        click(button("Restore", 0));
        if (draft() != "speed+,cache+,quota5h-" || results.Count != 1)
            throw new Exception("Restore did not preview the default order and selections.");
        click(button("Apply", 0));
        if (results.Count != 2 || !object.Equals(results[1], "default"))
            throw new Exception("Apply did not commit the restored defaults.");

        editor = open();
        click(button("Restore", 0));
        click(toggles()[2]);
        click(button("Cancel", 0));
        editor = open();
        if (results.Count != 3 || results[2] != null || draft() != "quota5h+,speed-,cache+")
            throw new Exception("Cancel retained a draft or sent preferences.");
        click(button("Restore", 0));
        click(button("MoveUp", 1));
        click(button("Apply", 0));
        var changed = new[] { new { kind = "cache", enabled = true }, new { kind = "speed", enabled = true },
            new { kind = "quota5h", enabled = false } };
        if (results.Count != 4 || Json.Encode(results[3]) != Json.Encode(changed))
            throw new Exception("Apply discarded an edit made after Restore.");
    }

    private static void CheckModelAlignment(double scale)
    {
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
        var w = new MonitorWindow("unused", new string[0]);
        var type = w.GetType();
        Func<string, FrameworkElement> field = name => (FrameworkElement)type.GetField(name, flags).GetValue(w);
        var panel = field("panel");
        w.Content = null;
        var root = new Border { Child = panel, Background = Brushes.White, UseLayoutRounding = true, SnapsToDevicePixels = true };
        TextElement.SetFontFamily(root, w.FontFamily);
        TextElement.SetFontSize(root, w.FontSize);
        TextOptions.SetTextFormattingMode(root, TextFormattingMode.Display);
        panel.Visibility = Visibility.Visible;
        var snapshot = new { @event = "snapshot", data = new { title = "GPT-6.3 Astra", subtitle = "max", fastMode = true } };
        type.GetMethod("Receive", flags).Invoke(w, new object[] { Json.Decode(Json.Encode(snapshot)) });
        var initial = new Size(360, 34);
        type.GetMethod("FitMetrics", flags).Invoke(w, new object[] { 360.0 });
        root.Measure(initial); root.Arrange(new Rect(initial)); root.UpdateLayout();
        VisualTreeHelper.SetRootDpi(root, new DpiScale(scale, scale));
        type.GetMethod("RefreshStripDpi", flags).Invoke(w, null);
        type.GetMethod("FitMetrics", flags).Invoke(w, new object[] { 360.0 });
        int width = (int)(360 * scale), height = (int)Math.Ceiling(34 * scale);
        var size = new Size(360, height / scale);
        root.Measure(size); root.Arrange(new Rect(size)); root.UpdateLayout();

        // Compare painted pixels. Equal element bounds can hide a displaced text baseline.
        var bitmap = new RenderTargetBitmap(width, height, 96 * scale, 96 * scale, PixelFormats.Pbgra32);
        bitmap.Render(root);
        var pixels = new byte[width * height * 4];
        bitmap.CopyPixels(pixels, width * 4, 0);
        var badge = field("effortBadge");
        double middle = (badge.TranslatePoint(new Point(), root).Y + badge.ActualHeight / 2) * scale;
        foreach (var name in new[] { "title", "effort", "bolt" }) {
            var control = field(name);
            int left = (int)Math.Round(control.TranslatePoint(new Point(), root).X * scale);
            int right = left + (int)Math.Round(control.ActualWidth * scale);
            int top = height, bottom = -1;
            for (int y = 4; y < height - 4; y++)
                for (int x = left; x < right; x++) {
                    if (pixels[4 * (y * width + x)] >= 170) continue;
                    top = Math.Min(top, y); bottom = Math.Max(bottom, y);
                }
            if (bottom < top || Math.Abs((top + bottom + 1) / 2.0 - middle) > 1.1)
                throw new Exception("Off-center " + name + " at " + scale + "x: " + top + ".." + bottom + ", center " + middle);
        }
        type.GetField("stopping", flags).SetValue(w, true);
        w.Close();
    }

    private static void CheckHistoryAndWidths()
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string folder = Path.Combine(root, "Codex", "app-1.2.3");
        Directory.CreateDirectory(Path.Combine(folder, "resources"));
        File.WriteAllText(Path.Combine(folder, "resources", "app.asar"), "");
        if (!WindowObserver.IsCodexImage(Path.Combine(root, "OpenAI.Codex_1", "app", "ChatGPT.exe"))
            || !WindowObserver.IsCodexImage(Path.Combine(folder, "Codex.exe"))
            || WindowObserver.IsCodexImage(Path.Combine(root, "ChatGPT", "app", "ChatGPT.exe"))
            || WindowObserver.IsCodexImage(Path.Combine(root, "Codex", "bin", "codex.exe"))
            || WindowObserver.IsCodexImage(Path.Combine(root, "Codex", "codex.exe")))
            throw new Exception("Codex desktop process detection failed.");
        var w = new MonitorWindow("unused", new string[0]);
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
        var type = typeof(MonitorWindow);
        Func<string, object> field = name => type.GetField(name, flags).GetValue(w);
        Action<object> receive = message => type.GetMethod("Receive", flags).Invoke(w, new object[] { Json.Decode(Json.Encode(message)) });
        var panel = (Border)field("panel");
        if (panel.Visibility != Visibility.Hidden) throw new Exception("Startup window flashed before positioning.");
        panel.Visibility = Visibility.Visible;
        receive(new { @event = "snapshot", data = new { title = "GPT-6.3 Astra", subtitle = "xhigh", fastMode = true,
            metrics = new[] { new { kind = "speed", value = "100.2 token/s" }, new { kind = "cache", value = "98%" } } } });
        foreach (int width in new[] { 740, 320, 180, 550, 740 }) {
            type.GetMethod("FitMetrics", flags).Invoke(w, new object[] { (double)width });
            var size = new Size(width, 34);
            panel.Measure(size); panel.Arrange(new Rect(size)); panel.UpdateLayout();
            var actions = (StackPanel)field("actions");
            var metrics = (StackPanel)field("metrics");
            var model = (StackPanel)field("model");
            double leftEdge = model.TranslatePoint(new Point(model.ActualWidth, 0), panel).X;
            double rightEdge = actions.TranslatePoint(new Point(0, 0), panel).X;
            double metricStart = metrics.TranslatePoint(new Point(0, 0), panel).X;
            if (metricStart + 0.5 < leftEdge || metricStart + metrics.ActualWidth > rightEdge + 0.5)
                throw new Exception("A counter was cropped at " + width);
            var right = actions.TranslatePoint(new Point(actions.ActualWidth, 0), panel);
            if (right.X > width + 0.5 || actions.ActualWidth < 62) throw new Exception("Actions clipped: " + width);
            if (width >= 550 && metrics.Children[0].Visibility != Visibility.Visible) throw new Exception("Speed did not return.");
        }
        type.GetField("expanded", flags).SetValue(w, true);
        var info = new { label = "GPT-6.3 Astra", value = "120 Token", price = "$0.01", share = 1.0, detail = "100 input" };
        var day = new { label = "2026-12-11", value = info.value, price = info.price, share = 1.0, children = new[] { info } };
        receive(new { @event = "history", reset = true, data = new { total = "120 Token", models = new[] { info }, dates = new[] { day } } });
        var tabs = (Button[])field("tabs");
        var rows = (StackPanel)field("rows");
        Action<Button> click = button => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        click(tabs[1]);
        if (rows.Children.Count != 1 || !(rows.Children[0] is StackPanel)) throw new Exception("Models page failed.");
        click(tabs[2]);
        click((Button)rows.Children[0]);
        if (rows.Children.Count != 2) throw new Exception("Date drill-down failed.");
        click((Button)rows.Children[0]);
        if (rows.Children.Count != 1) throw new Exception("Date collapse failed.");
        click(tabs[0]);
        if (rows.Children.Count != 0) throw new Exception("Overview retained stale history.");
        type.GetField("stopping", flags).SetValue(w, true);
        w.Close();
    }

    [STAThread]
    private static int Main()
    {
        try {
            CheckHistoryAndWidths();
            foreach (var scale in new[] { 1.0, 1.25, 1.5, 1.75, 2.0 }) CheckModelAlignment(scale);
            var window = new MonitorWindow("unused", new string[0]);
            CheckStripEditor(window);
            var type = typeof(MonitorWindow);
            var panel = (Border)type.GetField("panel", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(window);
            if (panel.Background.Opacity != 0.88 || window.Opacity != 1) throw new Exception("Strip background transparency changed.");
            type.GetField("expanded", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(window, true);
            type.GetMethod("ApplyColors", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(window, null);
            if (panel.Background.Opacity != 0.94 || window.Opacity != 1) throw new Exception("Details background transparency changed.");
            foreach (string name in new[] { "dockButton", "expandButton", "foldButton", "restoreButton", "refreshButton" }) {
                var button = (Button)type.GetField(name, BindingFlags.Instance | BindingFlags.NonPublic).GetValue(window);
                button.Width = 32; button.Height = 34;
                button.Measure(new Size(32, 34)); button.Arrange(new Rect(0, 0, 32, 34)); button.UpdateLayout();
                var glyph = (Viewbox)button.Content;
                var canvas = glyph.Child as Canvas;
                if (canvas == null || canvas.Width != 24 || canvas.Height != 24) throw new Exception("Icon canvas changed: " + name);
                var geometry = ((System.Windows.Shapes.Path)canvas.Children[0]).Data.Bounds;
                var center = new Point(geometry.X + geometry.Width / 2, geometry.Y + geometry.Height / 2);
                var normal = canvas.TransformToAncestor(button).Transform(center);
                glyph.RenderTransformOrigin = new Point(0.5, 0.5); glyph.RenderTransform = new RotateTransform(180);
                var rotated = canvas.TransformToAncestor(button).Transform(center);
                if (Math.Abs(normal.X - rotated.X) > 0.1 || Math.Abs(normal.Y - rotated.Y) > 0.1)
                    throw new Exception("Icon moved after rotation: " + name);
                if (Math.Abs(normal.X - button.ActualWidth / 2) > 0.6 || Math.Abs(normal.Y - button.ActualHeight / 2) > 0.6)
                    throw new Exception("Icon is off center: " + name);
            }
            var scroller = (ScrollViewer)type.GetMethod("CreateDetailsScroller", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(window, null);
            scroller.Content = new Border { Height = 500 };
            scroller.Measure(new Size(120, 100)); scroller.Arrange(new Rect(0, 0, 120, 100)); scroller.UpdateLayout();
            var bar = (ScrollBar)scroller.Template.FindName("PART_VerticalScrollBar", scroller);
            if (bar.ActualWidth != 5 || bar.Maximum != 400) throw new Exception("Thin scrollbar dimensions changed.");
            scroller.ScrollToVerticalOffset(80); scroller.UpdateLayout();
            if (scroller.VerticalOffset != 80) throw new Exception("Details scrolling failed.");
            type.GetField("stopping", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(window, true);
            window.Close();
            Console.WriteLine("Strip preferences, background transparency, icon centering, rotation stability, thin scrollbar and scrolling passed.");
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error.GetType().Name + ": " + error.Message);
            return 1;
        }
    }
}
