import {
  AbstractController,
  Data,
  logger,
  RequestValidationError,
  ValidatedRequest,
} from '@verkkokauppa/core'
import type { Response } from 'express'
import {
  calculateTotalsFromItems,
  checkLastValidPurchaseDateTime,
  createOrder,
  createOrderWithItems,
  Order,
  getEndOfDayInFinland,
  isVatPercentageUsedInOrderItems,
  setCustomerToOrder,
} from '@verkkokauppa/order-backend'
import {
  PaymentFilter,
  ReferenceType,
  savePaymentFiltersAdmin,
} from '@verkkokauppa/payment-backend'
import { getProductMapping } from '@verkkokauppa/product-mapping-backend'
import {
  customerSchema,
  itemsSchema,
  paymentFiltersSchema,
  typeSchema,
} from '../lib/validation'
import * as yup from 'yup'

const requestSchema = yup.object().shape({
  body: yup.object().shape({
    namespace: yup.string().required(),
    user: yup.string().required(),
    items: itemsSchema.notRequired(),
    customer: customerSchema.notRequired().default(undefined),
    paymentFilters: paymentFiltersSchema.notRequired(),
    lastValidPurchaseDateTime: yup.date().notRequired().default(undefined),
    type: typeSchema.notRequired().default(undefined),
    invoicingDate: yup.date().notRequired(),
  }),
})

export class CreateController extends AbstractController<typeof requestSchema> {
  protected readonly requestSchema = requestSchema

  protected async implementation(
    req: ValidatedRequest<typeof requestSchema>,
    res: Response
  ): Promise<any> {
    const { items, customer } = req.body
    let { lastValidPurchaseDateTime } = req.body

    if (lastValidPurchaseDateTime === undefined) {
      // only check vat code from items if items were given
      if (items) {
        const isVatCodeUsed = isVatPercentageUsedInOrderItems(items, '24')
        if (isVatCodeUsed) {
          lastValidPurchaseDateTime = getEndOfDayInFinland(
            process.env.FORCED_END_OF_DAY || '2024-08-31'
          )
          req.body.lastValidPurchaseDateTime = lastValidPurchaseDateTime
        }
      }
    }

    checkLastValidPurchaseDateTime(lastValidPurchaseDateTime)

    if (items && items.length > 0) {
      if (customer === undefined) {
        throw new RequestValidationError('body.customer is a required field')
      }
      return this.createWithItems(req, res)
    } else {
      return this.create(req, res)
    }
  }

  protected async create(
    req: ValidatedRequest<typeof requestSchema>,
    res: Response
  ): Promise<any> {
    const {
      namespace,
      user,
      paymentFilters,
      lastValidPurchaseDateTime,
      type,
      invoicingDate,
      customer,
    } = req.body
    logger.debug(`Create Order for namespace ${namespace} and user ${user}`)
    let orderData = await createOrder({
      namespace,
      user,
      lastValidPurchaseDateTime,
      type,
      invoicingDate,
    })

    const paymentFiltersData = await this.saveOrderPaymentFilters(
      orderData,
      paymentFilters
    )

    if (customer) {
      orderData = await setCustomerToOrder({
        orderId: orderData.orderId,
        user,
        customer: customer,
      })
    }

    const orderDto = new Data({
      ...orderData,
      paymentFilters: paymentFiltersData,
    })

    return this.created<any>(res, orderDto.serialize())
  }

  protected async createWithItems(
    req: ValidatedRequest<typeof requestSchema>,
    res: Response
  ): Promise<any> {
    const {
      namespace,
      user,
      items,
      customer,
      paymentFilters,
      lastValidPurchaseDateTime,
      type,
      invoicingDate,
    } = req.body
    logger.debug(
      `Create Order with Items for namespace ${namespace} and user ${user}`
    )

    // Set merchant id for items from corresponding product mapping
    for (const item of items) {
      const productMapping = await getProductMapping({
        productId: item.productId,
      })
      item.merchantId = productMapping ? productMapping.merchantId : null
    }

    const orderData = await createOrderWithItems({
      namespace,
      user,
      items,
      customer,
      ...calculateTotalsFromItems({ items }),
      lastValidPurchaseDateTime,
      type,
      invoicingDate,
    })

    const paymentFiltersData = await this.saveOrderPaymentFilters(
      orderData,
      paymentFilters
    )

    const dto = new Data({
      ...orderData,
      paymentFilters: paymentFiltersData,
    })
    return this.created<any>(res, dto.serialize())
  }

  private async saveOrderPaymentFilters(
    orderData: Order,
    paymentFilters: PaymentFilter[]
  ) {
    if (!!paymentFilters && paymentFilters.length > 0) {
      paymentFilters.forEach((filter: any) => {
        filter.referenceId = orderData.orderId
        filter.referenceType = ReferenceType.ORDER
      })
      return await savePaymentFiltersAdmin(paymentFilters)
    } else {
      return []
    }
  }
}
