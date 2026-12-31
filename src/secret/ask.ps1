# The password window src/secret/ask.mjs opens on Windows. Its words arrive as base64 JSON on standard input; what was typed leaves as
# base64 on standard output, the pipe agenv holds. Exit 10 is a window the person closed.
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$say = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
[Windows.Forms.Application]::EnableVisualStyles()
$form = [Windows.Forms.Form]@{ Text = $say.title; AutoSize = $true; AutoSizeMode = 'GrowAndShrink'; StartPosition = 'CenterScreen'; TopMost = $true; FormBorderStyle = 'FixedDialog'; MaximizeBox = $false; MinimizeBox = $false; Font = [Drawing.SystemFonts]::MessageBoxFont }
$rows = [Windows.Forms.FlowLayoutPanel]@{ FlowDirection = 'TopDown'; WrapContents = $false; AutoSize = $true; AutoSizeMode = 'GrowAndShrink'; Padding = 16 }
$width = [Drawing.Size]::new(420, 0)
$box = [Windows.Forms.TextBox]@{ Name = 'secret'; AccessibleName = $say.title; Width = 420; UseSystemPasswordChar = $true; Margin = 6 }
# The dots of a password box hide that an input method is on, so the window says it while the person types.
$warning = [Windows.Forms.Label]@{ Name = 'ascii'; Text = $say.ascii; AutoSize = $true; MaximumSize = $width; ForeColor = 'Firebrick'; Visible = $false }
$show = [Windows.Forms.CheckBox]@{ Name = 'show'; Text = $say.show; AutoSize = $true; Margin = 6 }
$keys = [Windows.Forms.FlowLayoutPanel]@{ FlowDirection = 'RightToLeft'; Width = 426; Height = 42 }
$ok = [Windows.Forms.Button]@{ Name = 'ok'; Text = $say.ok; DialogResult = 'OK'; Size = [Drawing.Size]::new(96, 32) }
$cancel = [Windows.Forms.Button]@{ Name = 'cancel'; Text = $say.cancel; DialogResult = 'Cancel'; Size = [Drawing.Size]::new(96, 32) }
$box.Add_TextChanged({ $warning.Visible = $box.Text -cmatch '[^\x20-\x7e]' })
$show.Add_CheckedChanged({ $box.UseSystemPasswordChar = -not $show.Checked })
$rows.Controls.Add([Windows.Forms.Label]@{ Name = 'text'; Text = $say.text.Replace("`n", [Environment]::NewLine); AutoSize = $true; MaximumSize = $width })
if ($say.error) { $rows.Controls.Add([Windows.Forms.Label]@{ Name = 'error'; Text = $say.error; AutoSize = $true; MaximumSize = $width; ForeColor = 'Firebrick'; Margin = [Windows.Forms.Padding]::new(3, 10, 3, 0) }) }
$keys.Controls.AddRange(@($cancel, $ok))
$rows.Controls.AddRange(@($box, $warning, $show, $keys))
$form.Controls.Add($rows)
$form.AcceptButton = $ok; $form.CancelButton = $cancel
# agenv starts every program hidden, and Windows hides that program's first window with it (measured 2026-12-30: the form was open and
# nobody could see it), so the window is taken down and up once.
$form.Add_Shown({ $form.WindowState = 'Minimized'; $form.WindowState = 'Normal'; $form.Activate(); $null = $box.Focus() })
# A window whose agenv has ended has nobody to hand the answer to, so it closes itself.
$owner = Get-Process -Id $say.owner
$watch = [Windows.Forms.Timer]@{ Interval = 500 }
$watch.Add_Tick({ if ($owner.HasExited) { $form.DialogResult = 'Cancel' } })
$watch.Start()
if ($form.ShowDialog() -ne 'OK') { exit 10 }
[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($box.Text)))
