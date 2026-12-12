using System;
using System.Collections;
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

internal static class LayoutCheck
{
    private const BindingFlags Flags = BindingFlags.Instance | BindingFlags.NonPublic;
    private static readonly Type WindowType = typeof(MonitorWindow);

    private static T Field<T>(MonitorWindow window, string name)
    {
        return (T)WindowType.GetField(name, Flags).GetValue(window);
    }

    private static void Receive(MonitorWindow window, string name, object data)
    {
        var message = Json.Decode(Json.Encode(new { @event = name, data }));
        WindowType.GetMethod("Receive", Flags).Invoke(window, new object[] { message });
    }

    private static IEnumerable<T> Descendants<T>(DependencyObject root) where T : DependencyObject
    {
        foreach (var child in LogicalTreeHelper.GetChildren(root).OfType<DependencyObject>()) {
            if (child is T) yield return (T)child;
            foreach (var nested in Descendants<T>(child)) yield return nested;
        }
    }

    private static void Click(ButtonBase button)
    {
        if (!button.IsEnabled) throw new Exception("Unexpected disabled control " + button.Name);
        // Raising a routed Click alone does not run ToggleButton.OnToggle.
        var box = button as CheckBox;
        if (box != null) box.IsChecked = box.IsChecked != true;
        button.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
    }

    private static void CheckEditor(MonitorWindow window, Dictionary<string, object> fixture)
    {
        var menu = Field<Border>(window, "panel").ContextMenu;
        var labels = Json.Map(Json.Get(Json.Map(Json.Get(fixture, "theme")), "labels"));
        if (!menu.Items.OfType<MenuItem>().Any(item => (string)item.Header == Json.Text(labels, "customizeStrip")))
            throw new Exception("Missing localized context menu command.");

        var preferences = Json.Map(Json.Get(fixture, "preferences"));
        var samples = Json.Map(Json.Get(Json.Map(Json.Get(fixture, "snapshot")), "metricSamples"));
        var results = new List<object>();
        Func<MonitorWindow.StripEditor> open = () => new MonitorWindow.StripEditor(window, preferences, samples, results.Add);
        var editor = open();
        Func<CheckBox[]> boxes = () => Descendants<CheckBox>(editor).ToArray();
        Func<string, int, Button> button = (name, index) => Descendants<Button>(editor).Where(b => b.Name == name).ElementAt(index);
        var size = new Size(392, 340);
        editor.Measure(size); editor.Arrange(new Rect(size)); editor.UpdateLayout();
        var viewport = Descendants<ScrollViewer>(editor).Single();
        viewport.ScrollToVerticalOffset(80); editor.UpdateLayout();
        if (viewport.VerticalOffset != 80 || !Descendants<TextBlock>(editor).Any(item => item.Text == samples["turnPrompt"].ToString()))
            throw new Exception("Unavailable scrolling or missing sample for an unselected metric.");

        var defaults = ((IEnumerable)Json.Get(preferences, "defaultOrder")).Cast<string>().ToArray();
        var initial = boxes().Select(item => item.IsChecked).ToArray();
        if (!boxes().Select(item => (string)item.Tag).SequenceEqual(defaults)
            || button("MoveUp", 0).IsEnabled || button("MoveDown", boxes().Length - 1).IsEnabled)
            throw new Exception("Initial fields or reorder boundaries changed.");
        foreach (var box in boxes().Where(item => item.IsChecked == true)) Click(box);
        if (button("Apply", 0).IsEnabled) throw new Exception("An empty selection can be applied.");
        button("Apply", 0).RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Click(boxes()[2]); Click(button("MoveUp", 2)); Click(button("MoveDown", 0));
        if ((string)boxes()[0].Tag != "turnCache" || boxes()[0].IsChecked != true || results.Count != 0)
            throw new Exception("Reordering lost a selection or committed a draft.");
        Click(button("Apply", 0));
        var expected = boxes().Select(item => new { kind = (string)item.Tag, enabled = item.IsChecked == true }).ToArray();
        if (results.Count != 1 || Json.Encode(results[0]) != Json.Encode(expected))
            throw new Exception("Apply lost the order or selection.");

        editor = open();
        Click(button("MoveDown", 0)); Click(boxes()[0]); Click(button("Restore", 0));
        if (!boxes().Select(item => (string)item.Tag).SequenceEqual(defaults)
            || !boxes().Select(item => item.IsChecked).SequenceEqual(initial) || results.Count != 1)
            throw new Exception("Restore did not preview the default order and selection.");
        Click(button("Apply", 0));
        if (results.Count != 2 || !object.Equals(results[1], "default"))
            throw new Exception("Restored preferences were not applied.");

        editor = open();
        Click(boxes()[0]); Click(button("Cancel", 0));
        editor = open();
        if (results.Count != 3 || results[2] != null || boxes()[0].IsChecked != initial[0])
            throw new Exception("Cancel retained a draft or sent preferences.");
        Click(button("Restore", 0)); Click(button("MoveUp", 1)); Click(button("Apply", 0));
        if (results.Count != 4 || results[3] is string) throw new Exception("Edits after Restore were lost.");
    }

    private static void CheckAlignment(MonitorWindow window, Border root, double scale)
    {
        int width = (int)Math.Round(root.ActualWidth * scale), height = (int)Math.Round(root.ActualHeight * scale);
        // Check painted pixels, since centered element bounds may still leave text baselines misaligned.
        var bitmap = new RenderTargetBitmap(width, height, 96 * scale, 96 * scale, PixelFormats.Pbgra32);
        bitmap.Render(root);
        var pixels = new byte[width * height * 4];
        bitmap.CopyPixels(pixels, width * 4, 0);
        var badge = Field<Border>(window, "effortBadge");
        double middle = (badge.TranslatePoint(new Point(), root).Y + badge.ActualHeight / 2) * scale;
        foreach (var name in new[] { "model", "effort" }) {
            var control = Field<TextBlock>(window, name);
            int left = (int)Math.Round(control.TranslatePoint(new Point(), root).X * scale);
            int right = left + (int)Math.Round(control.ActualWidth * scale);
            int top = height, bottom = -1;
            for (int y = 4; y < height - 4; y++)
                for (int x = left; x < right; x++) {
                    if (pixels[4 * (y * width + x) + 1] >= 180) continue;
                    top = Math.Min(top, y); bottom = Math.Max(bottom, y);
                }
            if (bottom < top || Math.Abs((top + bottom + 1) / 2.0 - middle) > 1.1)
                throw new Exception("Off-center " + name + " at " + scale + "x: " + top + ".." + bottom + ", center " + middle);
        }
    }

    private static void CheckWidths(MonitorWindow window, Border root, double scale)
    {
        VisualTreeHelper.SetRootDpi(root, new DpiScale(scale, scale));
        WindowType.GetMethod("RefreshStripDpi", Flags).Invoke(window, null);
        var model = Field<TextBlock>(window, "model");
        var effort = Field<TextBlock>(window, "effort");
        var badge = Field<Border>(window, "effortBadge");
        var fold = Field<Button>(window, "foldButton");
        var area = Field<Border>(window, "metricArea");
        var metrics = Field<StackPanel>(window, "metrics");
        var counts = new List<int>();
        foreach (int width in new[] { 340, 468, 740, 170, 112, 340 }) {
            var size = new Size(width, 32);
            root.Measure(size); root.Arrange(new Rect(size)); root.UpdateLayout();
            var shown = metrics.Children.Cast<UIElement>().Select(item => item.Visibility == Visibility.Visible).ToArray();
            int count = shown.Count(value => value);
            counts.Add(count);
            if (shown.Skip(count).Any(value => value)) throw new Exception("Metrics left their priority order.");
            double foldRight = fold.TranslatePoint(new Point(fold.ActualWidth, 0), root).X;
            if (metrics.ActualWidth > area.ActualWidth + 0.5 || foldRight > width + 0.5)
                throw new Exception("Clipping at " + width + " DIPs (" + scale + "x), metrics " + metrics.ActualWidth
                    + "/" + area.ActualWidth + ", fold edge " + foldRight + ", identity " + Field<Grid>(window, "identity").ActualWidth
                    + ", strip " + Field<DockPanel>(window, "strip").ActualWidth + ", root " + root.ActualWidth);
            if (width >= 340) {
                double modelWidth = model.ActualWidth;
                model.Measure(new Size(Double.PositiveInfinity, 32));
                if (model.Text != "Gemini 4 Neon" || model.DesiredSize.Width > modelWidth + 1
                    || effort.Text != "High" || badge.Visibility != Visibility.Visible)
                    throw new Exception("The full model or effort was hidden at " + width + " DIPs.");
                if (width == 340) CheckAlignment(window, root, scale);
            }
        }
        if (counts[0] < 2 || counts[1] <= counts[0] || counts[2] <= counts[1] || counts[3] >= counts[0]
            || counts[4] != 0 || counts[5] != counts[0])
            throw new Exception("Unexpected metric counts at " + scale + "x: " + String.Join(", ", counts)
                + ", area " + area.ActualWidth + ", widths " + String.Join(", ", Field<List<double>>(window, "metricWidths")));
    }

    private static void CheckLanguage(Dictionary<string, object> fixture)
    {
        var window = new MonitorWindow(false);
        var panel = (Border)window.Content;
        window.Content = null;
        var root = new Border { Child = panel, Background = Brushes.White, UseLayoutRounding = true, SnapsToDevicePixels = true };
        TextElement.SetFontFamily(root, window.FontFamily);
        TextElement.SetFontSize(root, window.FontSize);
        TextOptions.SetTextFormattingMode(root, TextFormattingMode.Display);
        foreach (var name in new[] { "theme", "preferences", "snapshot" }) Receive(window, name, fixture[name]);
        CheckEditor(window, fixture);
        foreach (double scale in new[] { 1.0, 1.25, 1.5, 1.75, 2.0 }) CheckWidths(window, root, scale);
        string longName = "An unusually long model name that needs truncation";
        Receive(window, "snapshot", new { title = longName, effort = "Thinking" });
        var compact = new Size(170, 32);
        root.Measure(compact); root.Arrange(new Rect(compact)); root.UpdateLayout();
        var model = Field<TextBlock>(window, "model");
        var badge = Field<Border>(window, "effortBadge");
        var fold = Field<Button>(window, "foldButton");
        if ((string)model.ToolTip != longName || badge.Visibility != Visibility.Visible
            || badge.TranslatePoint(new Point(badge.ActualWidth, 0), root).X > fold.TranslatePoint(new Point(), root).X)
            throw new Exception("A long model obscured the effort badge or fold control.");
        // Keep this detached test visual off screen while exercising the native folded state.
        WindowType.GetField("dragging", Flags).SetValue(window, true);
        Receive(window, "window", new { folded = true, docked = true });
        if (panel.Child != Field<Button>(window, "restoreButton") || panel.Background.Opacity != 0.89)
            throw new Exception("Folding changed the bar's handle or background.");
        Receive(window, "snapshot", new { title = "Other model", effort = "" });
        Receive(window, "window", new { folded = false, docked = true });
        if (panel.Child != Field<DockPanel>(window, "strip") || Field<TextBlock>(window, "model").Text != "Other model"
            || Field<Border>(window, "effortBadge").Visibility != Visibility.Collapsed)
            throw new Exception("Unfolding retained the previous model or effort.");
        WindowType.GetField("stopping", Flags).SetValue(window, true);
        window.Close();
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try {
            var fixtures = Json.Decode(File.ReadAllText(args[0]));
            foreach (var pair in fixtures) {
                CheckLanguage(Json.Map(pair.Value));
                Console.WriteLine(pair.Key + " passed editor, width, folding and 100-200% DPI checks.");
            }
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error);
            return 1;
        }
    }
}
