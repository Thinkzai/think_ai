import { useEffect, useState } from 'react';
import { apiRequest } from '@/api/http';
import { AppButton } from '@/components/common/AppButton';

// The backend exposes this endpoint only when managed configuration is
// explicitly enabled. A failed capability check keeps the entry hidden.
export function CopilotConfigEntry({ onOpen }: { onOpen: () => void }) {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let current = true;
    void apiRequest<never>('/admin/copilot-config')
      .then(result => { if (current) setAvailable(result.success === true); })
      .catch(() => { if (current) setAvailable(false); });
    return () => { current = false; };
  }, []);
  return available ? <AppButton title="Copilot settings" variant="secondary" onPress={onOpen} /> : null;
}
