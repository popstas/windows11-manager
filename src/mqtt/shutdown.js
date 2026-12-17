function registerServiceShutdown({ stop, log, proc = process }) {
  let stopping = false;
  async function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    log(`${signal}: снимаю доступность в Home Assistant и отключаюсь`);
    try {
      await stop();
    } catch (error) {
      log(`остановка службы: ${error.message}`, 'error');
      proc.exit(1);
      return;
    }
    proc.exit(0);
  }
  proc.on('SIGINT', () => shutdown('SIGINT'));
  proc.on('SIGTERM', () => shutdown('SIGTERM'));
}

export { registerServiceShutdown };
