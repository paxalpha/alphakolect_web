'use client';

import { useParams } from 'next/navigation';
import { CustomerDetail } from '../../../../customers/customer-detail';

export default function CustomerPage() {
  const { customerId } = useParams<{ customerId: string }>();
  return <CustomerDetail customerId={customerId} />;
}
