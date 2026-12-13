
export function sellableItemExistsSql(shopIdRef: string): string {
  return `EXISTS (
         SELECT 1
           FROM app.menu_items si
          WHERE si.shop_id = ${shopIdRef}
            AND si.status = 'VISIBLE'
            AND si.price_vnd > 0
       )`;
}
