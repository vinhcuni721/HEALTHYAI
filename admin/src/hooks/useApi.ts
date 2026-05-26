import { useState, useCallback } from 'react';
import type { AxiosRequestConfig } from 'axios';
import { api } from '../lib/api';

interface UseApiState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

type ApiError = {
  response?: {
    data?: {
      message?: string;
    };
  };
};

export function useApi<T = unknown>() {
  const [state, setState] = useState<UseApiState<T>>({
    data: null,
    loading: false,
    error: null,
  });

  const execute = useCallback(async (config: AxiosRequestConfig) => {
    setState({ data: null, loading: true, error: null });
    try {
      const response = await api(config);
      const responseData = response.data as T;
      setState({ data: responseData, loading: false, error: null });
      return responseData;
    } catch (error: unknown) {
      const apiError = error && typeof error === 'object' ? (error as ApiError) : {};
      const errorMessage = apiError.response?.data?.message || 'Co loi xay ra';
      setState({ data: null, loading: false, error: errorMessage });
      throw error;
    }
  }, []);

  const reset = useCallback(() => {
    setState({ data: null, loading: false, error: null });
  }, []);

  return { ...state, execute, reset };
}
