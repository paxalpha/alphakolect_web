'use client';

import { use } from 'react';
import { InvestmentApplicationDetail } from '../../../../investments/application-detail';

export default function InvestmentApplicationPage({
  params,
}: {
  params: Promise<{ investmentApplicationId: string }>;
}) {
  const { investmentApplicationId } = use(params);
  return <InvestmentApplicationDetail investmentApplicationId={investmentApplicationId} />;
}
