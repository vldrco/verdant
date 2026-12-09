/**
 * Lightweight toast notifications inside #toast-root.
 */
export function showToast(message, variant = 'info', durationMs = 2800) {
  const root = document.getElementById('toast-root');
  if (!root || !message) return;

  const toast = document.createElement('div');
  toast.className = `toast-pill toast-pill--${variant}`;
  toast.textContent = message;

  root.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.2s ease';
    setTimeout(() => toast.remove(), 220);
  }, durationMs);
}
