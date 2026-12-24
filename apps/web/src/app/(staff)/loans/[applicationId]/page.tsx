'use client';

import { use } from 'react';
import { LoanApplicationDetail } from '../../../../loans/application-detail';

export default function LoanApplicationPage({ params }: { params: Promise<{ applicationId: string }> }) {
  const { applicationId } = use(params);
  return <LoanApplicationDetail applicationId={applicationId} />;
}
