function registerServiceShutdown({ stop, log, proc = process, graceMs = 3000 }) {
  let stopping = false;
  let timer;
  let exited = false;
  function finish(code) {
    if (exited) return;
    exited = true;
    clearTimeout(timer);
    proc.exit(code);
  }
  async function shutdown(signal) {
    if (stopping) return finish(1);
    timer = setTimeout(() => finish(1), graceMs);
    stopping = true;
    log(`${signal}: снимаю доступность в Home Assistant и отключаюсь`);
    try {
      await stop();
    } catch (error) {
      log(`остановка службы: ${error.message}`, 'error');
      finish(1);
      return;
    }
    finish(0);
  }
  proc.on('SIGINT', () => shutdown('SIGINT'));
  proc.on('SIGTERM', () => shutdown('SIGTERM'));
}

export { registerServiceShutdown };
