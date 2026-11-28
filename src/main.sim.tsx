/**
 * Стенд-эмулятор телефона (simulator.html).
 *
 * Запускает настоящий UI приложения в рамке 390 px и подменяет нативный мост,
 * чтобы пройти поток обновления — скачивание, прогресс, разрешение, установщик —
 * без APK и без телефона.
 */
import './sim/install';
import './demo/localApi';
import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { hydrateCommunityStorage } from './lib/community';
import { simLog, simSettings } from './sim/bridge';

const PANEL: React.CSSProperties = {
  position: 'fixed',
  top: 16,
  right: 16,
  width: 340,
  maxHeight: 'calc(100vh - 32px)',
  overflowY: 'auto',
  zIndex: 9999,
  background: '#0d1420',
  color: '#dbe6f5',
  border: '1px solid #22304a',
  borderRadius: 16,
  padding: 16,
  font: '12px/1.5 ui-sans-serif, system-ui, sans-serif',
  boxShadow: '0 20px 60px rgba(0,0,0,.55)',
};

const SimPanel: React.FC = () => {
  const [, force] = useState(0);
  const [granted, setGranted] = useState(simSettings.permissionGranted);
  const [fail, setFail] = useState(simSettings.failDownload);
  const [speed, setSpeed] = useState(simSettings.downloadMs);

  useEffect(() => {
    const update = () => force((n) => n + 1);
    window.addEventListener('simlog', update);
    return () => window.removeEventListener('simlog', update);
  }, []);

  const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 };

  return (
    <div style={PANEL}>
      <div style={{ fontWeight: 800, fontSize: 14, letterSpacing: '.2px' }}>
        Эмулятор ПульсСети
      </div>
      <div style={{ opacity: 0.6, marginTop: 4 }}>
        Рамка 390 px · настоящий UI · подменный нативный мост
      </div>

      <label style={row}>
        <input
          type="checkbox"
          checked={granted}
          onChange={(e) => {
            simSettings.permissionGranted = e.target.checked;
            setGranted(e.target.checked);
          }}
        />
        Разрешение на установку выдано
      </label>

      <label style={row}>
        <input
          type="checkbox"
          checked={fail}
          onChange={(e) => {
            simSettings.failDownload = e.target.checked;
            setFail(e.target.checked);
          }}
        />
        Имитировать обрыв загрузки
      </label>

      <label style={{ ...row, display: 'block' }}>
        Скорость загрузки: {(speed / 1000).toFixed(1)} с
        <input
          type="range"
          min={1500}
          max={12000}
          step={500}
          value={speed}
          style={{ width: '100%', marginTop: 6 }}
          onChange={(e) => {
            const value = Number(e.target.value);
            simSettings.downloadMs = value;
            setSpeed(value);
          }}
        />
      </label>

      <button
        type="button"
        onClick={() => window.location.reload()}
        style={{
          marginTop: 14,
          width: '100%',
          padding: '9px 12px',
          borderRadius: 10,
          border: '1px solid #2c4a76',
          background: '#14243a',
          color: '#cfe3ff',
          fontWeight: 700,
          cursor: 'pointer',
        }}
      >
        Перезапустить приложение
      </button>

      <div style={{ marginTop: 14, fontWeight: 700, opacity: 0.75 }}>Вызовы моста</div>
      <div
        style={{
          marginTop: 6,
          maxHeight: 220,
          overflowY: 'auto',
          background: '#080e18',
          border: '1px solid #1b2740',
          borderRadius: 10,
          padding: 8,
          fontFamily: 'ui-monospace, monospace',
          fontSize: 10.5,
          whiteSpace: 'pre-wrap',
        }}
      >
        {simLog.length === 0 ? '—' : simLog.map((line, i) => <div key={i}>{line}</div>)}
      </div>
    </div>
  );
};

async function boot() {
  await hydrateCommunityStorage();
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <div
        style={{
          width: 390,
          height: '100vh',
          overflowY: 'auto',
          overflowX: 'hidden',
          position: 'relative',
          borderRight: '1px solid #1b2740',
          background: '#050910',
        }}
      >
        <App />
      </div>
      <SimPanel />
    </React.StrictMode>
  );
}

void boot();
