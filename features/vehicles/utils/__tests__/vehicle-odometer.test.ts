import {describe, expect, it} from 'vitest';

import type {Vehicle} from '../../types';
import {updateVehicleSchema} from '../../validation';
import {formatOdometerInput, normalizeOdometer, odometerToInput} from '../vehicle-format';
import {buildVehicleFormPayload, buildVehicleFormState} from '../vehicle-form-state';

const vehicle = {
  plate: 'ABC1D23',
  vehicleType: 'Truck',
  initialOdometerKm: 980.5,
  currentOdometerKm: 125430.5,
  assetStatus: 'active',
} as unknown as Vehicle;

/** Abre a edição, digita (ou não) um hodômetro e devolve o que chega ao servidor. */
function submit(typed?: string) {
  const payload = buildVehicleFormPayload(buildVehicleFormState(vehicle), {
    isEdit: true,
    currentOdometerKm: typed ?? odometerToInput(vehicle.currentOdometerKm),
    loadedOdometerKm: vehicle.currentOdometerKm,
  });
  return updateVehicleSchema.parse(payload);
}

describe('hodômetro com casa decimal', () => {
  it('salvar sem mexer não envia o hodômetro atual e mantém o inicial', () => {
    const input = submit();
    expect(input.currentOdometerKm).toBeUndefined();
    expect(input.initialOdometerKm).toBe(980.5);
  });

  it('mudar o hodômetro grava exatamente o que foi digitado', () => {
    expect(submit('125431,2').currentOdometerKm).toBe(125431.2);
    expect(submit('126000').currentOdometerKm).toBe(126000);
    expect(submit('126.000').currentOdometerKm).toBe(126000);
  });

  it('tirar a casa decimal conta como mudança', () => {
    expect(submit('125430').currentOdometerKm).toBe(125430);
  });

  it('nunca multiplica por 10 um número com ponto decimal', () => {
    expect(normalizeOdometer('125430.5')).toBe(125430.5);
    expect(normalizeOdometer('980.5')).toBe(980.5);
    expect(normalizeOdometer(125430.5)).toBe(125430.5);
    expect(normalizeOdometer('125.430')).toBe(125430);
    expect(normalizeOdometer('125.430,5')).toBe(125430.5);
    expect(normalizeOdometer('')).toBe(0);
    expect(normalizeOdometer('abc', 7)).toBe(7);
  });

  it('campo mostra vírgula e aceita digitação e milhar', () => {
    expect(odometerToInput(125430.5)).toBe('125430,5');
    expect(odometerToInput(180250)).toBe('180250');
    expect(formatOdometerInput('125430,')).toBe('125430,');
    expect(formatOdometerInput('125430,57')).toBe('125430,5');
    expect(formatOdometerInput('125430.')).toBe('125430,');
    expect(formatOdometerInput('125.430')).toBe('125430');
    expect(formatOdometerInput('12a3')).toBe('123');
  });
});
