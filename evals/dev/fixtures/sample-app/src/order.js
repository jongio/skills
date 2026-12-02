export function quoteRetail(items) {
  let subtotal = 0;
  for (const item of items) {
    subtotal += item.price * item.qty;
  }
  const tax = Math.round(subtotal * 0.08 * 100) / 100;
  return { subtotal, tax, total: Math.round((subtotal + tax) * 100) / 100 };
}

export function quoteWholesale(items) {
  let subtotal = 0;
  for (const item of items) {
    subtotal += item.price * item.qty;
  }
  const discount = subtotal >= 100 ? Math.round(subtotal * 0.1 * 100) / 100 : 0;
  const taxable = subtotal - discount;
  const tax = Math.round(taxable * 0.08 * 100) / 100;
  return { subtotal, discount, tax, total: Math.round((taxable + tax) * 100) / 100 };
}
