import { createKeyFactory } from '@/shared/lib/queryKeys';
const root = createKeyFactory('laboratory-verification');
export const verificationKeys = { all: root.all, assurance: (requestScope, lifetimeScope) => [...root.all, requestScope, lifetimeScope, 'own-assurance'] };
