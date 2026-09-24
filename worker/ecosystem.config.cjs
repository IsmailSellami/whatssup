module.exports = {
  apps: [
    {
      name: 'whatssup-worker',
      cwd: __dirname,
      script: 'src/index.js',
      interpreter: 'node',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 10,
      restart_delay: 5000,
      kill_timeout: 15000,
      wait_ready: false,
      env: {
        NODE_ENV: 'production',
        PORT: '8747',
        HOST: '127.0.0.1',
      },
    },
  ],
};