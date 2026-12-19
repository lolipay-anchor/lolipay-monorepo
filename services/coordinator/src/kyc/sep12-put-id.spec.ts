import { NotFoundException, ValidationPipe } from '@nestjs/common';
import { Keypair } from '@stellar/stellar-sdk';
import { CustomerPutDto } from './dto/customer-put.dto';
import { Sep12Controller } from './sep12.controller';

const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true });
const parse = (body: object) => pipe.transform(body, { type: 'body', metatype: CustomerPutDto });

const account = Keypair.random().publicKey();
const stranger = Keypair.random().publicKey();
const req = { user: { address: account }, is: () => null };

function build() {
  const service = { put: jest.fn().mockResolvedValue({ id: account }), get: jest.fn() };
  return { service, controller: new Sep12Controller(service as any) };
}

describe('put with id', () => {
  it('put with id is accepted by the body validation', async () => {
    await expect(parse({ id: account })).resolves.toMatchObject({ id: account });
  });

  it('put with id over 120 characters is refused', async () => {
    await expect(parse({ id: 'x'.repeat(121) })).rejects.toMatchObject({
      response: { message: ['id must be shorter than or equal to 120 characters'] },
    });
  });

  it('put with id of 77 characters, the longest this anchor issues, is accepted', async () => {
    const longest = `${account}:${'9'.repeat(20)}`;
    expect(longest).toHaveLength(77);
    await expect(parse({ id: longest })).resolves.toMatchObject({ id: longest });
  });

  it('put with id null counts as no id', async () => {
    const { controller, service } = build();
    await controller.put(req, (await parse({ id: null, first_name: 'Ana' })) as any);
    expect(service.put).toHaveBeenCalledWith(account, { first_name: 'Ana' });
  });

  it('put with id empty is not the caller and answers 404', async () => {
    const { controller, service } = build();
    const err = await controller.put(req, (await parse({ id: '' })) as any).catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with id and transaction_id accepts both and passes neither on', async () => {
    const { controller, service } = build();
    await controller.put(req, (await parse({ id: account, transaction_id: 't1', first_name: 'Ana' })) as any);
    expect(service.put).toHaveBeenCalledWith(account, { first_name: 'Ana' });
  });

  it('put with id of the caller behaves exactly as without it', async () => {
    const without = build();
    const withId = build();
    const body = { first_name: 'Ana', last_name: 'Budi' };
    const a = await without.controller.put(req, (await parse(body)) as any);
    const b = await withId.controller.put(req, (await parse({ ...body, id: account })) as any);
    expect(b).toEqual(a);
    expect(withId.service.put.mock.calls).toEqual(without.service.put.mock.calls);
    expect(withId.service.put.mock.calls[0][1]).not.toHaveProperty('id');
  });

  it('put with id of somebody else answers 404 with the body a get gives and writes nothing', async () => {
    const { controller, service } = build();
    const viaGet = await controller.get(req, { id: stranger } as any).catch((e) => e);
    const viaPut = await controller.put(req, (await parse({ id: stranger, first_name: 'Ana' })) as any).catch((e) => e);
    expect(viaPut).toBeInstanceOf(NotFoundException);
    expect(viaPut.getResponse()).toEqual(viaGet.getResponse());
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with id of an unknown customer is indistinguishable from the id of somebody else', async () => {
    const { controller, service } = build();
    const one = await controller.put(req, (await parse({ id: stranger })) as any).catch((e) => e);
    const two = await controller.put(req, (await parse({ id: 'no-such-id' })) as any).catch((e) => e);
    expect(one.getResponse()).toEqual(two.getResponse());
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with id of the caller and a matching account and memo goes through', async () => {
    const memo = '1001';
    const subject = `${account}:${memo}`;
    const { controller, service } = build();
    await controller.put({ user: { address: subject }, is: () => null }, (await parse({ id: subject, account, memo, type: 'customer' })) as any);
    expect(service.put).toHaveBeenCalledWith(subject, {});
  });

  it('put with id of the caller and an account that is not the caller still answers 400 from the account check', async () => {
    const { controller, service } = build();
    await expect(controller.put(req, (await parse({ id: account, account: stranger })) as any)).rejects.toThrow('account does not match');
    expect(service.put).not.toHaveBeenCalled();
  });
});
