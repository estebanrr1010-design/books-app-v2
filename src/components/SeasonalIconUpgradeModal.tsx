import { useState } from 'react';
import {
  copyTextImmediateFromGesture,
  downloadAndDecryptShelfTransfer,
  generateTransferCredentials,
  markTransferCompletedOnServer,
  parseTransferTokenFromInput,
  triggerDirectJsonDownload,
  uploadEncryptedShelfTransfer,
  type GeneratedTransferCredentials,
  type ShelfBackupPayload
} from '../notifications/seasonalIconUpgrade';

export type SeasonalIconModalMode = 'upgrade' | 'safari-guide' | 'restore';

function HolidayAppIconPreviewBadge({ size = 62 }: { size?: number }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: '22.37%',
        overflow: 'hidden',
        flexShrink: 0,
        boxShadow:
          '0 10px 26px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 248, 240, 0.18)'
      }}
    >
      <svg viewBox="0 0 512 512" width={size} height={size} xmlns="http://www.w3.org/2000/svg">
        <rect width="512" height="512" fill="#0b0908" />
        <rect x="166.1" y="173.1" width="27.6" height="52.2" fill="#3b7357" />
        <rect x="200.8" y="165.2" width="27.6" height="60.1" fill="#d89246" />
        <rect x="236.3" y="177.8" width="27.6" height="47.5" fill="#527792" />
        <rect x="260.7" y="258.3" width="27.6" height="56.9" fill="#b04245" />
        <rect x="296.2" y="265.4" width="27.6" height="49.8" fill="#7b9f81" />
        <g
          stroke="#ffffff"
          strokeWidth="16.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        >
          <line x1="131" y1="142" x2="131" y2="392" />
          <line x1="381" y1="142" x2="381" y2="392" />
          <line x1="131" y1="232.7" x2="381" y2="232.7" />
          <line x1="131" y1="322.6" x2="381" y2="322.6" />
          <line x1="131" y1="392" x2="381" y2="392" />
        </g>
        <g
          transform="translate(363 156) rotate(38) scale(6.45)"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path
            d="M -7.6 -1.6 C -6.9 -11.8 0.4 -16.8 6.8 -13.6 C 7.7 -13.1 8.3 -12.3 9.2 -12.4 C 10.4 -12.5 11.7 -11.6 13.0 -10.1 C 14.8 -8.1 16.0 -5.8 16.7 -3.4 C 14.9 -4.9 13.1 -5.4 11.5 -6.8 C 10.7 -5.3 9.6 -5.1 8.9 -6.2 C 8.2 -4.5 7.9 -3.1 7.6 -1.6 Z"
            fill="#d12c2e"
            stroke="none"
          />
          <g transform="translate(17.5 -1.3)">
            <path
              d="M 2.35 0 C 3.65 1.32 2.98 2.98 1.18 2.04 C 0.68 3.82 -0.68 3.82 -1.18 2.04 C -2.98 2.98 -3.65 1.32 -2.35 0 C -3.65 -1.32 -2.98 -2.98 -1.18 -2.04 C -0.68 -3.82 0.68 -3.82 1.18 -2.04 C 2.98 -2.98 3.65 -1.32 2.35 0 Z"
              fill="#ffffff"
              stroke="#0b0908"
              strokeOpacity="0.42"
              strokeWidth="0.18"
            />
          </g>
          <path
            d="M -8.6 -1.2 C -10.0 -0.6 -10.0 1.3 -8.5 1.9 C -7.7 3.1 -5.6 3.2 -4.5 2.1 C -3.3 3.3 -1.1 3.3 0.0 2.1 C 1.1 3.3 3.3 3.3 4.5 2.1 C 5.6 3.2 7.7 3.1 8.5 1.9 C 10.0 1.3 10.0 -0.6 8.6 -1.2 C 7.7 -2.6 5.5 -2.8 4.4 -1.7 C 3.2 -3.0 1.1 -3.0 0.0 -1.8 C -1.1 -3.0 -3.2 -3.0 -4.4 -1.7 C -5.5 -2.8 -7.7 -2.6 -8.6 -1.2 Z"
            fill="#ffffff"
            stroke="#0b0908"
            strokeOpacity="0.42"
            strokeWidth="0.20"
          />
        </g>
      </svg>
    </div>
  );
}

export function SeasonalIconUpgradeModal({
  mode,
  bookCount,
  safariTransferToken,
  onBuildBackupJson,
  onApplyRestoredPayload,
  onPickLocalBackupFile,
  onDismiss
}: {
  mode: SeasonalIconModalMode;
  bookCount: number;
  safariTransferToken?: string | null;
  onBuildBackupJson: () => Promise<{ jsonStr: string; fileName: string }>;
  onApplyRestoredPayload: (payload: ShelfBackupPayload) => Promise<void>;
  onPickLocalBackupFile: () => void;
  onDismiss: (permanent?: boolean) => void;
}) {
  const [isBusy, setIsBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [preparedTransfer, setPreparedTransfer] = useState<{
    creds: GeneratedTransferCredentials;
    jsonStr: string;
    fileName: string;
    cloudOk: boolean;
  } | null>(null);

  const [showManualPasteBox, setShowManualPasteBox] = useState(false);
  const [manualTokenInput, setManualTokenInput] = useState('');

  const handlePrepareUpgrade = async () => {
    if (isBusy) return;
    // Generate credentials & copy link SYNCHRONOUSLY inside the user's tap gesture so iOS WebKit allows clipboard write!
    const creds = generateTransferCredentials();
    const copyPromise = copyTextImmediateFromGesture(creds.reinstallUrl);

    setIsBusy(true);
    setStatusMsg('Encrypting backup & preparing instant transfer…');

    try {
      const [{ jsonStr, fileName }] = await Promise.all([onBuildBackupJson(), copyPromise]);

      // Automatically trigger the local .json safety backup download
      triggerDirectJsonDownload(jsonStr, fileName);

      // Upload end-to-end encrypted 24h snapshot to Cloudflare Worker
      const uploadRes = await uploadEncryptedShelfTransfer(jsonStr, creds);

      setPreparedTransfer({
        creds,
        jsonStr,
        fileName,
        cloudOk: uploadRes.ok
      });

      if (uploadRes.ok) {
        setStatusMsg('✓ Reinstall link copied & safety .json backup downloaded!');
      } else {
        setStatusMsg('✓ Safety .json backup downloaded & Safari link copied!');
      }
    } catch {
      setStatusMsg('Could not prepare backup — try again or use Settings → Backup.');
    } finally {
      setIsBusy(false);
    }
  };

  const runRestoreWithString = async (rawText: string) => {
    setIsBusy(true);
    setStatusMsg('Decrypting & restoring your Shelf library…');
    const res = await downloadAndDecryptShelfTransfer(rawText);
    if (!res.ok || !res.payload) {
      setIsBusy(false);
      setShowManualPasteBox(true);
      setStatusMsg(
        res.error ||
          'Paste your copied Shelf transfer link below, or choose your downloaded .json file.'
      );
      return;
    }

    try {
      await onApplyRestoredPayload(res.payload);
      if (res.code) {
        void markTransferCompletedOnServer(res.code);
      }
      setIsBusy(false);
      onDismiss(true);
    } catch {
      setIsBusy(false);
      setStatusMsg('Failed to write restored books — try choosing your .json backup file.');
    }
  };

  const handlePasteAndRestore = async () => {
    if (isBusy) return;
    if (manualTokenInput.trim() && parseTransferTokenFromInput(manualTokenInput)) {
      await runRestoreWithString(manualTokenInput);
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      try {
        const clipText = await navigator.clipboard.readText();
        if (clipText && parseTransferTokenFromInput(clipText)) {
          await runRestoreWithString(clipText);
          return;
        }
      } catch {
        // iOS clipboard read denied or unavailable — open direct paste field smoothly
      }
    }

    setShowManualPasteBox(true);
    setStatusMsg('Long-press the box below → Paste your copied transfer link:');
  };

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 320,
        background: 'rgba(10, 8, 7, 0.68)',
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px 16px'
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 362,
          background: 'rgba(22, 19, 17, 0.97)',
          border: '1px solid rgba(223, 180, 106, 0.36)',
          borderRadius: 24,
          padding: '18px 18px 16px',
          boxShadow:
            '0 28px 64px rgba(0, 0, 0, 0.85), inset 0 1px 0 rgba(255, 248, 240, 0.16)',
          color: '#f5f0e8',
          display: 'flex',
          flexDirection: 'column',
          gap: 13
        }}
      >
        {/* Header with New Holiday Icon Preview */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 13 }}>
          <HolidayAppIconPreviewBadge size={58} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14.5, fontWeight: 700, color: '#faf5ec', lineHeight: 1.25 }}>
              {mode === 'upgrade'
                ? 'Holiday Home Screen Icon'
                : mode === 'safari-guide'
                ? 'Add Your New Holiday Icon'
                : 'Restore Your Shelf Library'}
            </div>
            <div
              style={{
                fontSize: 11.5,
                color: '#bfb5a8',
                marginTop: 3,
                lineHeight: 1.35
              }}
            >
              {mode === 'upgrade'
                ? `Switch to the seasonal icon & keep all ${bookCount} book${bookCount === 1 ? '' : 's'} automatically.`
                : mode === 'safari-guide'
                ? 'Add Shelf from Safari to place the new Holiday logo on your Home Screen.'
                : 'Reinstalling for the Holiday icon? Bring your books back in one tap.'}
            </div>
          </div>
        </div>

        {/* MODE 1: UPGRADE FROM EXISTING IPHONE HOME SCREEN APP */}
        {mode === 'upgrade' && !preparedTransfer && (
          <>
            <div
              style={{
                background: 'rgba(255, 248, 240, 0.045)',
                border: '1px solid rgba(255, 248, 240, 0.10)',
                borderRadius: 14,
                padding: '10px 12px',
                fontSize: 11.5,
                color: '#d8cfc4',
                lineHeight: 1.42
              }}
            >
              iPhone locks Home Screen icons when first added. Tap below to{' '}
              <strong style={{ color: '#faf5ec' }}>
                auto-save a backup &amp; copy an instant restore link
              </strong>{' '}
              for your new icon.
            </div>

            {statusMsg && (
              <div style={{ fontSize: 11, color: '#d8c3a5', textAlign: 'center' }}>{statusMsg}</div>
            )}

            <button
              onClick={handlePrepareUpgrade}
              disabled={isBusy}
              style={{
                width: '100%',
                padding: '11px 14px',
                borderRadius: 13,
                border: '1px solid rgba(225, 92, 92, 0.55)',
                background: 'linear-gradient(135deg, #c92d2f 0%, #9e2224 100%)',
                color: '#ffffff',
                fontSize: 13,
                fontWeight: 700,
                cursor: isBusy ? 'wait' : 'pointer',
                boxShadow: '0 10px 24px rgba(180, 34, 36, 0.36)'
              }}
            >
              {isBusy ? 'Preparing Encrypted Backup…' : '🎅 Save Backup & Copy Reinstall Link'}
            </button>

            <button
              onClick={() => onDismiss(true)}
              style={{
                width: '100%',
                padding: '7px 10px',
                borderRadius: 10,
                border: 'none',
                background: 'transparent',
                color: '#9e9488',
                fontSize: 11.5,
                fontWeight: 500,
                cursor: 'pointer'
              }}
            >
              Keep current icon (available anytime in ⚙️ Settings)
            </button>
          </>
        )}

        {/* MODE 1 STEP 2: PREPARED & READY TO ADD IN SAFARI */}
        {mode === 'upgrade' && preparedTransfer && (
          <>
            <div
              style={{
                background: 'rgba(132, 169, 140, 0.14)',
                border: '1px solid rgba(154, 198, 164, 0.36)',
                borderRadius: 12,
                padding: '8px 11px',
                fontSize: 11.5,
                fontWeight: 600,
                color: '#d4ebd9',
                textAlign: 'center'
              }}
            >
              {statusMsg || '✓ Backup saved & link copied!'}
            </div>

            <div
              style={{
                background: 'rgba(255, 248, 240, 0.045)',
                border: '1px solid rgba(255, 248, 240, 0.10)',
                borderRadius: 14,
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
                fontSize: 11.5,
                color: '#e5ddd2',
                lineHeight: 1.38
              }}
            >
              <div>
                <strong>1.</strong> Open <strong>Safari</strong> and paste the copied link.
              </div>
              <div>
                <strong>2.</strong> Tap <strong>Share → Add to Home Screen</strong>.
              </div>
              <div>
                <strong>3.</strong> Open the <strong>new Holiday Shelf icon</strong> and tap{' '}
                <strong>Paste &amp; Restore</strong>{' '}
                <span style={{ color: '#b8aea2' }}>
                  (then delete this old icon once your books appear!).
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 7 }}>
              <button
                onClick={async () => {
                  const ok = await copyTextImmediateFromGesture(
                    preparedTransfer.creds.reinstallUrl
                  );
                  setStatusMsg(
                    ok
                      ? '✓ Reinstall link copied to clipboard!'
                      : `Code: ${preparedTransfer.creds.token}`
                  );
                }}
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: '1px solid rgba(255, 248, 240, 0.18)',
                  background: 'rgba(255, 248, 240, 0.09)',
                  color: '#faf5ec',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                📋 Copy Link Again
              </button>

              <button
                onClick={() =>
                  triggerDirectJsonDownload(preparedTransfer.jsonStr, preparedTransfer.fileName)
                }
                style={{
                  flex: 1,
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: '1px solid rgba(255, 248, 240, 0.18)',
                  background: 'rgba(255, 248, 240, 0.09)',
                  color: '#faf5ec',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                💾 Save .json Again
              </button>
            </div>

            <button
              onClick={() => onDismiss(true)}
              style={{
                width: '100%',
                padding: '7px 10px',
                borderRadius: 10,
                border: 'none',
                background: 'transparent',
                color: '#a39a90',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              Close
            </button>
          </>
        )}

        {/* MODE 2: SAFARI GUIDE WHEN USER OPENS ?xfer=... IN SAFARI */}
        {mode === 'safari-guide' && (
          <>
            <div
              style={{
                background: 'rgba(255, 248, 240, 0.05)',
                border: '1px solid rgba(255, 248, 240, 0.12)',
                borderRadius: 14,
                padding: '11px 13px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                fontSize: 12,
                color: '#ebe3d8',
                lineHeight: 1.4
              }}
            >
              <div>
                <strong>1.</strong> Tap Safari&apos;s <strong>Share</strong> button below →{' '}
                <strong>Add to Home Screen</strong>.
              </div>
              <div>
                <strong>2.</strong> Open the new <strong>Shelf</strong> icon on your Home Screen and
                tap <strong>Paste &amp; Restore</strong>!
              </div>
            </div>

            {statusMsg && (
              <div style={{ fontSize: 11, color: '#cce3d1', textAlign: 'center' }}>{statusMsg}</div>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              {safariTransferToken && (
                <button
                  onClick={async () => {
                    const ok = await copyTextImmediateFromGesture(safariTransferToken);
                    setStatusMsg(
                      ok
                        ? '✓ Restore key copied! Ready to paste in your new icon.'
                        : safariTransferToken
                    );
                  }}
                  style={{
                    flex: 1,
                    padding: '9px 12px',
                    borderRadius: 11,
                    border: '1px solid rgba(132, 169, 140, 0.44)',
                    background: 'rgba(132, 169, 140, 0.22)',
                    color: '#e2f2e5',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  📋 Copy Restore Key
                </button>
              )}

              <button
                onClick={() => onDismiss(false)}
                style={{
                  padding: '9px 14px',
                  borderRadius: 11,
                  border: '1px solid rgba(255, 248, 240, 0.16)',
                  background: 'rgba(255, 248, 240, 0.08)',
                  color: '#d8cfc4',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Got it
              </button>
            </div>
          </>
        )}

        {/* MODE 3: RESTORE ON NEWLY INSTALLED HOME SCREEN ICON */}
        {mode === 'restore' && (
          <>
            {showManualPasteBox && (
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  value={manualTokenInput}
                  onChange={(e) => setManualTokenInput(e.target.value)}
                  placeholder="Paste Shelf link or restore code…"
                  style={{
                    flex: 1,
                    height: 36,
                    padding: '0 11px',
                    borderRadius: 10,
                    border: '1px solid rgba(255, 248, 240, 0.22)',
                    background: 'rgba(255, 248, 240, 0.07)',
                    color: '#faf5ec',
                    fontSize: 12,
                    outline: 'none'
                  }}
                />
                <button
                  onClick={() => void runRestoreWithString(manualTokenInput)}
                  disabled={isBusy || !manualTokenInput.trim()}
                  style={{
                    height: 36,
                    padding: '0 13px',
                    borderRadius: 10,
                    border: '1px solid rgba(132, 169, 140, 0.45)',
                    background: 'rgba(132, 169, 140, 0.28)',
                    color: '#e8f5ea',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: isBusy ? 'wait' : 'pointer'
                  }}
                >
                  Go
                </button>
              </div>
            )}

            {statusMsg && (
              <div
                style={{
                  fontSize: 11,
                  color: statusMsg.startsWith('✓') ? '#cce3d1' : '#dec5a8',
                  lineHeight: 1.35,
                  textAlign: 'center'
                }}
              >
                {statusMsg}
              </div>
            )}

            <button
              onClick={() => void handlePasteAndRestore()}
              disabled={isBusy}
              style={{
                width: '100%',
                padding: '11px 14px',
                borderRadius: 13,
                border: '1px solid rgba(144, 194, 154, 0.52)',
                background: 'rgba(132, 169, 140, 0.28)',
                color: '#eef8f0',
                fontSize: 13,
                fontWeight: 700,
                cursor: isBusy ? 'wait' : 'pointer'
              }}
            >
              {isBusy ? 'Restoring Your Library…' : '📋 Paste & Restore Library Instantly'}
            </button>

            <button
              onClick={() => {
                onDismiss(true);
                onPickLocalBackupFile();
              }}
              disabled={isBusy}
              style={{
                width: '100%',
                padding: '9px 12px',
                borderRadius: 11,
                border: '1px solid rgba(255, 248, 240, 0.16)',
                background: 'rgba(255, 248, 240, 0.07)',
                color: '#e7dfd5',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              📂 Or Choose Downloaded .json Backup File
            </button>

            <button
              onClick={() => onDismiss(true)}
              style={{
                width: '100%',
                padding: '6px 10px',
                borderRadius: 10,
                border: 'none',
                background: 'transparent',
                color: '#9e9488',
                fontSize: 11.5,
                fontWeight: 500,
                cursor: 'pointer'
              }}
            >
              Start a Fresh Shelf
            </button>
          </>
        )}
      </div>
    </div>
  );
}
