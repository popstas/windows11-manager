-- Обвязка теста звонка (src/claude-wt/bell-lua.test.js): заглушка модуля
-- wezterm, настоящий wezterm.lua, обработчик 'bell' на каждую строку stdin.
-- Строка: <cmd>\31<ключ>\31<заголовок>. cmd = set — переписать список одним
-- ключом со свежим временем; keep — список не трогать. Заголовок !error —
-- панель, у которой get_title() падает. Ответ — play или mute на строку.
local wez_path, home, layout, detail = arg[1], arg[2], arg[3], arg[4]
local played = false
local log_line
local handlers = {}
local any = setmetatable({}, { __index = function() return function() return {} end end })
local mux_pane = { pane_id = function() return 7 end }
local tab = { panes = function() return layout == 'split' and { mux_pane, {} } or { mux_pane } end }
local mux_window = { tabs = function() return layout == 'tabs' and { tab, {} } or { tab } end }
local window = { mux_window = function()
  if layout == 'error' then error('unavailable mux window') end
  return mux_window
end }
package.loaded['wezterm'] = {
  home_dir = home,
  action = any,
  on = function(name, fn) handlers[name] = fn end,
  action_callback = function(fn) return fn end,
  background_child_process = function() played = true end,
  config_builder = function() return {} end,
  font = function(x) return x end,
  log_info = function(line) log_line = line end,
  procinfo = layout ~= 'no-pid' and { pid = function() return layout == 'other-pid' and 43 or 42 end } or nil,
  gui = layout ~= 'no-gui' and {
    gui_windows = function() return layout == 'windows' and { window, {} } or { window } end,
  } or nil,
}
dofile(wez_path)
for line in io.lines() do
  local cmd, key, title = line:match('^(%a+)\31(.-)\31(.*)$')
  if cmd == 'set' then
    local f = assert(io.open(home .. '/.wezterm-bell-children', 'w'))
    f:write('# wezterm-bell-children ', os.time(), '\n', key, '\n')
    f:close()
  end
  local pane = {
    get_title = function() if title == '!error' then error('boom') end; return title end,
    pane_id = function() return layout == 'other-pane' and 8 or 7 end,
  }
  played = false
  log_line = ''
  handlers['bell'](window, pane)
  io.write(detail == 'detail' and log_line or (played and 'play' or 'mute'), '\n')
end
