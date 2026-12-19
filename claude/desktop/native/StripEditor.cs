using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using Forms = System.Windows.Forms;

internal sealed partial class MonitorWindow
{
    private Dictionary<string, object> preferences;
    private Popup settingsPopup;
    private bool HasPreferences { get { return preferences != null && Json.Get(preferences, "items") is IEnumerable; } }

    private void EditStrip()
    {
        if (!HasPreferences || !IsVisible || settingsPopup != null) return;
        if (detailsPopup != null) detailsPopup.IsOpen = false;

        var anchor = folded ? (FrameworkElement)panel : strip;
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

        var samples = Json.Map(latest == null ? null : Json.Get(latest, "metricSamples"));
        var editor = new StripEditor(this, preferences, samples, delegate(object value)
        {
            if (value != null) Send("preferences", value);
            popup.IsOpen = false;
        });
        editor.Width = Math.Min(392, Math.Max(1, work.Width / scale - 8));
        editor.MaxHeight = Math.Min(612, work.Height / scale * 0.73);
        popup.HorizontalOffset = anchor.ActualWidth - editor.Width;
        popup.VerticalOffset = below ? 4 : -4;
        popup.Child = editor;
        popup.Opened += delegate { editor.MoveFocus(new TraversalRequest(FocusNavigationDirection.First)); };
        popup.Closed += delegate { settingsPopup = null; };
        settingsPopup = popup;
        popup.IsOpen = true;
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
        return new ScrollViewer
        {
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Content = content,
            Template = (ControlTemplate)XamlReader.Parse(template)
        };
    }

    // Changes stay in the popup until Apply. Live snapshots cannot replace a user's draft.
    internal sealed class StripEditor : Border
    {
        private sealed class Field
        {
            public string Kind, Label, Sample;
            public bool Enabled, DefaultEnabled;
        }

        private readonly MonitorWindow owner;
        private readonly List<Field> fields = new List<Field>();
        private readonly List<string> defaults;
        private readonly StackPanel list = new StackPanel();
        private readonly TextBlock count = new TextBlock();
        private readonly Button apply;
        private readonly ScrollViewer viewport;
        private readonly Action<object> finish;
        private readonly ControlTemplate checkTemplate = FlatTemplate(false, typeof(CheckBox));
        private bool reset;

        internal StripEditor(MonitorWindow owner, Dictionary<string, object> data,
            Dictionary<string, object> samples, Action<object> finish)
        {
            this.owner = owner;
            this.finish = finish;
            foreach (object value in (IEnumerable)Json.Get(data, "items"))
            {
                var item = Json.Map(value);
                string kind = Json.Text(item, "kind");
                fields.Add(new Field
                {
                    Kind = kind,
                    Label = Json.Text(item, "label"),
                    Enabled = Json.Flag(item, "enabled"),
                    DefaultEnabled = Json.Flag(item, "defaultEnabled"),
                    Sample = Json.Text(samples, kind)
                });
            }
            defaults = ((IEnumerable)Json.Get(data, "defaultOrder")).Cast<string>().ToList();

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
            Typography.SetNumeralAlignment(count, FontNumeralAlignment.Tabular);
            KeyboardNavigation.SetTabNavigation(this, KeyboardNavigationMode.Cycle);

            var body = new DockPanel();
            var header = new StackPanel { Margin = new Thickness(17, 14, 17, 12) };
            var caption = new DockPanel();
            count.FontSize = 11;
            count.Foreground = owner.accent;
            count.VerticalAlignment = VerticalAlignment.Center;
            var pill = new Border
            {
                Child = count,
                Background = owner.soft,
                CornerRadius = new CornerRadius(5),
                Padding = new Thickness(8, 3, 8, 3),
                Margin = new Thickness(6, 0, 0, 0)
            };
            DockPanel.SetDock(pill, Dock.Right);
            caption.Children.Add(pill);
            caption.Children.Add(new TextBlock
            {
                Text = owner.T("customizeStrip", "Customize strip"),
                Foreground = owner.ink,
                VerticalAlignment = VerticalAlignment.Center,
                FontSize = 15,
                FontWeight = FontWeights.SemiBold
            });
            header.Children.Add(caption);
            header.Children.Add(new TextBlock
            {
                Text = owner.T("customHint", "Higher items appear first when space is limited."),
                TextWrapping = TextWrapping.Wrap,
                FontSize = 11.5,
                Foreground = owner.muted,
                Margin = new Thickness(0, 6, 0, 0)
            });
            DockPanel.SetDock(header, Dock.Top);
            body.Children.Add(header);

            var controls = new DockPanel { Margin = new Thickness(10, 10, 14, 10), LastChildFill = false };
            var restore = Command(owner.T("restoreDefaults", "Restore defaults"), Restore, false);
            restore.Name = "Restore";
            controls.Children.Add(restore);
            apply = Command(owner.T("apply", "Apply"), Apply, true);
            apply.Name = "Apply";
            DockPanel.SetDock(apply, Dock.Right);
            controls.Children.Add(apply);
            var cancel = Command(owner.T("cancel", "Cancel"), delegate { finish(null); }, false);
            cancel.Name = "Cancel";
            cancel.Margin = new Thickness(0, 0, 6, 0);
            DockPanel.SetDock(cancel, Dock.Right);
            controls.Children.Add(cancel);
            DockPanel.SetDock(controls, Dock.Bottom);
            body.Children.Add(controls);

            viewport = CreateScroller(list);
            viewport.Padding = new Thickness();
            var frame = new Border
            {
                BorderBrush = owner.line,
                BorderThickness = new Thickness(0, 1, 0, 1),
                Padding = new Thickness(9, 4, 3, 4),
                Child = viewport
            };
            body.Children.Add(frame);
            Child = body;

            PreviewKeyDown += delegate(object sender, KeyEventArgs e)
            {
                if (e.Key == Key.Escape) { e.Handled = true; finish(null); }
                else if (e.Key == Key.Enter && !(e.OriginalSource is Button)) { e.Handled = true; Apply(); }
            };
            DrawRows(-1);
        }

        private Button Command(string text, Action command, bool primary)
        {
            var content = new TextBlock
            {
                Text = text,
                Margin = new Thickness(12, 0, 12, 0),
                FontSize = 12,
                Foreground = primary ? owner.surface : owner.ink,
                FontWeight = primary ? FontWeights.SemiBold : FontWeights.Normal
            };
            var button = new Button
            {
                Height = 29,
                MinWidth = 62,
                Template = FlatTemplate(true),
                Content = content,
                Background = primary ? owner.accent : Brushes.Transparent,
                Cursor = Cursors.Hand
            };
            AutomationProperties.SetName(button, text);
            button.MouseEnter += delegate { if (primary) button.Opacity = 0.86; else button.Background = owner.soft; };
            button.MouseLeave += delegate { if (primary) button.Opacity = button.IsEnabled ? 1 : 0.4; else button.Background = Brushes.Transparent; };
            button.Click += delegate { command(); };
            return button;
        }

        private void Apply()
        {
            if (!fields.Any(delegate(Field item) { return item.Enabled; })) return;
            object payload = reset
                ? (object)"default"
                : fields.Select(delegate(Field item) { return new { kind = item.Kind, enabled = item.Enabled }; }).ToArray();
            finish(payload);
        }

        private void Restore()
        {
            fields.Sort(delegate(Field a, Field b) { return defaults.IndexOf(a.Kind).CompareTo(defaults.IndexOf(b.Kind)); });
            foreach (var field in fields) field.Enabled = field.DefaultEnabled;
            reset = true;
            DrawRows(-1);
            viewport.ScrollToTop();
        }

        private void UpdateCount()
        {
            int n = fields.Count(delegate(Field item) { return item.Enabled; });
            count.Text = owner.T("enabledCount", "{count} selected").Replace("{count}", n.ToString(CultureInfo.CurrentCulture));
            apply.IsEnabled = n > 0;
            apply.Opacity = n > 0 ? 1 : 0.4;
        }

        private void Move(int from, int to)
        {
            if (from == to || to < 0 || to >= fields.Count) return;
            var item = fields[from];
            fields.RemoveAt(from);
            fields.Insert(to, item);
            reset = false;
            DrawRows(to);
        }

        private Button Arrow(int index, int delta)
        {
            var field = fields[index];
            bool up = delta < 0;
            int target = index + delta;
            var button = owner.IconButton(up ? "M6,15 L12,9 L18,15" : "M6,9 L12,15 L18,9", delegate { Move(index, target); });
            button.Width = 25;
            button.Height = 24;
            button.IsEnabled = target >= 0 && target < fields.Count;
            button.Opacity = button.IsEnabled ? 1 : 0.22;
            button.Cursor = button.IsEnabled ? Cursors.Hand : Cursors.Arrow;
            button.Name = up ? "MoveUp" : "MoveDown";
            button.ToolTip = up ? owner.T("moveUp", "Move up") : owner.T("moveDown", "Move down");
            AutomationProperties.SetName(button, field.Label + " " + button.ToolTip);
            return button;
        }

        private CheckBox Toggle(Field field)
        {
            var tick = Glyph("M5,12 L10,17 L19,7", owner.surface, 13, 13);
            var box = new Border
            {
                Height = 15,
                Width = 15,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(4),
                Child = tick,
                Margin = new Thickness(0, 0, 10, 0)
            };
            var text = new TextBlock
            {
                Text = field.Label,
                VerticalAlignment = VerticalAlignment.Center,
                FontSize = 12.5,
                TextTrimming = TextTrimming.CharacterEllipsis
            };
            var sample = new TextBlock
            {
                Text = field.Sample,
                Foreground = owner.muted,
                VerticalAlignment = VerticalAlignment.Center,
                FontSize = 11.5,
                MaxWidth = 100,
                Margin = new Thickness(6, 0, 10, 0),
                TextTrimming = TextTrimming.CharacterEllipsis
            };
            Typography.SetNumeralAlignment(sample, FontNumeralAlignment.Tabular);
            var content = new DockPanel { Background = Brushes.Transparent, Margin = new Thickness(9, 0, 0, 0) };
            content.Children.Add(box);
            DockPanel.SetDock(sample, Dock.Right);
            content.Children.Add(sample);
            content.Children.Add(text);
            var toggle = new CheckBox
            {
                IsChecked = field.Enabled,
                Cursor = Cursors.Hand,
                Template = checkTemplate,
                Content = content,
                Background = Brushes.Transparent,
                Tag = field.Kind,
                Height = 28
            };
            AutomationProperties.SetName(toggle, field.Label);
            Action sync = delegate
            {
                tick.Visibility = field.Enabled ? Visibility.Visible : Visibility.Hidden;
                box.Background = field.Enabled ? owner.accent : Brushes.Transparent;
                box.BorderBrush = field.Enabled ? owner.accent : owner.muted;
                text.Foreground = field.Enabled ? owner.ink : owner.muted;
            };
            sync();
            toggle.Click += delegate
            {
                reset = false;
                field.Enabled = toggle.IsChecked == true;
                sync();
                UpdateCount();
            };
            return toggle;
        }

        private void DrawRows(int focus)
        {
            list.Children.Clear();
            for (int i = 0; i < fields.Count; i++)
            {
                int index = i;
                var row = new DockPanel { Height = 30 };
                var buttons = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                buttons.Children.Add(Arrow(i, -1));
                buttons.Children.Add(Arrow(i, 1));
                DockPanel.SetDock(buttons, Dock.Right);
                row.Children.Add(buttons);
                var toggle = Toggle(fields[i]);
                row.Children.Add(toggle);
                var border = new Border { Child = row, Background = Brushes.Transparent, CornerRadius = new CornerRadius(5) };
                border.MouseEnter += delegate { border.Background = owner.soft; };
                border.MouseLeave += delegate { border.Background = Brushes.Transparent; };
                border.PreviewKeyDown += delegate(object sender, KeyEventArgs e)
                {
                    if (Keyboard.Modifiers != ModifierKeys.Alt || (e.SystemKey != Key.Up && e.SystemKey != Key.Down)) return;
                    e.Handled = true;
                    Move(index, index + (e.SystemKey == Key.Up ? -1 : 1));
                };
                list.Children.Add(border);
                if (index == focus)
                {
                    toggle.Loaded += delegate { toggle.Focus(); toggle.BringIntoView(); };
                }
            }
            UpdateCount();
        }
    }
}
