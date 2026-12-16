import { useCallback, useState } from 'react';
import { View } from 'react-native';

import { GuidedTourOverlay } from '@/features/onboarding/components/GuidedTourOverlay';
import { setOnboardingCompleted } from '@/features/onboarding/utils/onboardingStorage';

import { RoleSelectionScreen, type UserRole } from './RoleSelectionScreen';
import { WelcomeCarouselScreen } from './WelcomeCarouselScreen';

interface Props {
  onFinish: () => void;
}

type Step = 'carousel' | 'role' | 'tour';

export function OnboardingFlowScreen({ onFinish }: Props) {
  const [step, setStep] = useState<Step>('carousel');
  const [selectedRole, setSelectedRole] = useState<UserRole | null>(null);

  const handleCarouselComplete = useCallback(() => {
    setStep('role');
  }, []);

  const handleSkipCarousel = useCallback(() => {
    setStep('role');
  }, []);

  // The selection only tailors the guided tour. Account roles are assigned by
  // administrators on the server; clients must never set their own role.
  const handleRoleSelected = useCallback((role: UserRole) => {
    setSelectedRole(role);
    setStep('tour');
  }, []);

  const handleTourDismiss = useCallback(async () => {
    try {
      if (typeof setOnboardingCompleted === 'function') {
        await setOnboardingCompleted();
      }
    } catch (e) {
      console.warn('Failed to save onboarding state:', e);
    }
    onFinish();
  }, [onFinish]);

  return (
    <View style={{ flex: 1 }}>
      {step === 'carousel' && (
        <WelcomeCarouselScreen
          onComplete={handleCarouselComplete}
          onSkip={handleSkipCarousel}
        />
      )}
      {step === 'role' && <RoleSelectionScreen onRoleSelected={handleRoleSelected} />}
      {step === 'tour' && selectedRole && (
        <GuidedTourOverlay role={selectedRole} onDismiss={handleTourDismiss} />
      )}
    </View>
  );
}

export default OnboardingFlowScreen;
