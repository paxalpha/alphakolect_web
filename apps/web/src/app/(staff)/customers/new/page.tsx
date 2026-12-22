'use client';

import { CustomerCreate } from '../../../../customers/customer-create';
import { visit } from '../../../../ui/visit';

export default function NewCustomerPage() {
  return <CustomerCreate go={visit} />;
}
