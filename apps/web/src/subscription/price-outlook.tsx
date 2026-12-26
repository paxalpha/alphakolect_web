'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { Failure, Loading } from '../ui/states';

// What the business will be charged (P10): the next bill at today's agents, and the prices with their start dates.

export function PriceOutlook() {
  const query = useQuery({
    queryKey: ['subscription-price-outlook'],
    queryFn: () => unwrap(api().GET('/v1/merchant/subscription/price-outlook')),
  });
  if (query.isPending) return <Loading what="the prices" />;
  if (query.isError) return <Failure error={query.error} retry={() => void query.refetch()} />;
  const { nextCharge, prices } = query.data;
  return (
    <section aria-label="What you will be charged">
      <h2>What you will be charged</h2>
      {nextCharge ? (
        <p>
          {nextCharge.expected
            ? `With your ${nextCharge.agents} active agents today, the bill on ${nextCharge.billingOn} would be ${formatMoney(nextCharge.expected)}.`
            : `With your ${nextCharge.agents} active agents today, a price has still to be agreed with AlphaKolect.`}
        </p>
      ) : null}
      <div className="table">
        <table aria-label="Prices by number of agents">
          <thead>
            <tr>
              <th scope="col">Agents</th>
              <th scope="col">Price a month</th>
              <th scope="col">From</th>
            </tr>
          </thead>
          <tbody>
            {prices.map((p) => (
              <tr key={`${p.minAgents}-${p.effectiveFrom}`}>
                <td>
                  {p.minAgents} to {p.maxAgents}
                </td>
                <td>{formatMoney(p.price)}</td>
                <td>{p.effectiveFrom}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>For 21 or more agents the price is agreed with your business.</p>
    </section>
  );
}
